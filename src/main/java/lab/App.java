package lab;

import com.sun.net.httpserver.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;

public final class App {
    private static final Semaphore SLOTS = new Semaphore(2);
    static String env(String name, String fallback) { return System.getenv().getOrDefault(name,fallback); }
    static String quote(String value) {
        StringBuilder out=new StringBuilder("\"");
        for(char ch:value.toCharArray()) {
            switch(ch) {
                case '"' -> out.append("\\\""); case '\\' -> out.append("\\\\");
                case '\n' -> out.append("\\n"); case '\r' -> out.append("\\r"); case '\t' -> out.append("\\t");
                default -> { if(ch<32) out.append(String.format("\\u%04x",(int)ch)); else out.append(ch); }
            }
        }
        return out.append('"').toString();
    }
    static String json(Lab.Event e) {
        return "{\"sequence\":"+e.sequence()+",\"buyer\":"+e.buyer()+",\"phase\":"+quote(e.phase())+",\"message\":"+quote(e.message())+",\"elapsedMs\":"+e.elapsedMs()+"}";
    }
    static String json(Lab.Result r) {
        return "{\"runId\":"+quote(r.runId())+",\"strategy\":"+quote(r.strategy().name())+",\"buyers\":"+r.buyers()+",\"sold\":"+r.sold()+",\"remaining\":"+r.remaining()+",\"rejected\":"+r.rejected()+",\"errors\":"+r.errors()+",\"durationMs\":"+r.durationMs()+"}";
    }
    static void respond(HttpExchange x,int status,String type,String body) throws IOException {
        byte[] data=body.getBytes(StandardCharsets.UTF_8);
        x.getResponseHeaders().set("Content-Type",type+"; charset=utf-8");
        x.getResponseHeaders().set("Cache-Control","no-store");
        x.getResponseHeaders().set("X-Content-Type-Options","nosniff");
        x.sendResponseHeaders(status,data.length);
        try(var out=x.getResponseBody()) { out.write(data); }
    }
    static Map<String,String> query(URI uri) {
        Map<String,String> result=new HashMap<>();
        if(uri.getRawQuery()!=null) for(String pair:uri.getRawQuery().split("&")) {
            String[] kv=pair.split("=",2);result.put(URLDecoder.decode(kv[0],StandardCharsets.UTF_8),kv.length==2?URLDecoder.decode(kv[1],StandardCharsets.UTF_8):"");
        }
        return result;
    }
    private record Frame(String type,String data) {}
    public static void main(String[] args) throws Exception {
        Lab lab=new Lab(env("JDBC_URL","jdbc:postgresql://"+env("DB_HOST","localhost")+":"+env("DB_PORT",System.getenv("DB_HOST")==null?"55432":"5432")+"/"+env("DB_NAME","racelab")+"?connectTimeout=3&socketTimeout=15"),env("DB_USER","lab"),env("DB_PASSWORD","lab-local-only"));
        lab.initialize();
        HttpServer server=HttpServer.create(new InetSocketAddress(Integer.parseInt(env("PORT","8088"))),32);
        server.setExecutor(Executors.newVirtualThreadPerTaskExecutor());
        server.createContext("/api/health",x -> {
            boolean healthy=lab.healthy();respond(x,healthy?200:503,"application/json","{\"database\":"+quote(healthy?"connected":"unavailable")+"}");
        });
        server.createContext("/api/run",x -> {
            if(!x.getRequestMethod().equals("POST")) { respond(x,405,"application/json","{\"error\":\"Use POST\"}");return; }
            if("cross-site".equals(x.getRequestHeaders().getFirst("Sec-Fetch-Site"))) {respond(x,403,"application/json","{\"error\":\"Use this site's interface\"}");return;}
            Lab.Strategy strategy; int buyers,delay;
            try {
                var q=query(x.getRequestURI());strategy=Lab.Strategy.valueOf(q.getOrDefault("strategy","unsafe"));
                buyers=Integer.parseInt(q.getOrDefault("buyers","5"));delay=Integer.parseInt(q.getOrDefault("delay","650"));
                if(buyers<2||buyers>12||delay<0||delay>1200) throw new IllegalArgumentException();
            } catch(IllegalArgumentException e) {respond(x,400,"application/json","{\"error\":\"Choose a valid strategy, 2–12 buyers, and 0–1200 ms delay\"}");return;}
            if(!SLOTS.tryAcquire()) {respond(x,429,"application/json","{\"error\":\"Lab busy. Two experiments are already running; try again shortly.\"}");return;}
            final Lab.Strategy selected=strategy;final int count=buyers,pause=delay;
            BlockingQueue<Frame> frames=new LinkedBlockingQueue<>();
            Thread.ofVirtual().start(() -> {
                try {frames.add(new Frame("result",json(lab.run(selected,count,pause,e -> frames.add(new Frame("transaction",json(e)))))));}
                catch(Exception e) {frames.add(new Frame("failure","{\"error\":\"Experiment failed. Check PostgreSQL and try again.\"}")); e.printStackTrace();}
                finally {frames.add(new Frame("end","{}")); SLOTS.release();}
            });
            try {
                x.getResponseHeaders().set("Content-Type","text/event-stream; charset=utf-8");
                x.getResponseHeaders().set("Cache-Control","no-cache, no-transform");
                x.getResponseHeaders().set("X-Accel-Buffering","no");
                x.sendResponseHeaders(200,0);
                try(var out=x.getResponseBody()) {
                    while(true) {
                        Frame frame=frames.poll(30,TimeUnit.SECONDS);
                        if(frame==null) throw new IOException("Stream timeout");
                        out.write(("event: "+frame.type()+"\ndata: "+frame.data()+"\n\n").getBytes(StandardCharsets.UTF_8));out.flush();
                        if(frame.type().equals("end")) break;
                    }
                }
            } catch(InterruptedException e) {Thread.currentThread().interrupt();}
              catch(IOException e) {x.close();} // A disconnected client does not interrupt in-flight commits.
        });
        server.createContext("/",x -> {
            if(!x.getRequestMethod().equals("GET")&&!x.getRequestMethod().equals("HEAD")) {respond(x,405,"text/plain","Method not allowed");return;}
            String path=x.getRequestURI().getPath();
            String file=switch(path) {case "/" -> "index.html";case "/style.css" -> "style.css";case "/app.js" -> "app.js";case "/favicon.svg" -> "favicon.svg";default -> null;};
            if(file==null) {respond(x,404,"text/plain","Not found");return;}
            String type=file.endsWith("css")?"text/css":file.endsWith("js")?"text/javascript":file.endsWith("svg")?"image/svg+xml":"text/html";
            respond(x,200,type,Files.readString(Path.of("web",file)));
        });
        Runtime.getRuntime().addShutdownHook(new Thread(() -> server.stop(1)));
        server.start();System.out.println("Race Condition Lab → http://localhost:"+server.getAddress().getPort());
    }
}
