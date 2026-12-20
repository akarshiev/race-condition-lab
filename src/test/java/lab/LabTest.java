package lab;

import java.util.*;
import java.util.concurrent.*;

public final class LabTest {
    private static void check(boolean condition,String message) {
        if(!condition) throw new AssertionError(message);
    }
    public static void main(String[] args) throws Exception {
        Lab lab=new Lab(App.env("JDBC_URL","jdbc:postgresql://localhost:55432/racelab?connectTimeout=3&socketTimeout=15"),App.env("DB_USER","lab"),App.env("DB_PASSWORD","lab-local-only"));
        lab.initialize();check(lab.healthy(),"PostgreSQL must be available");
        int passed=0;
        for(var strategy:Lab.Strategy.values()) {
            for(int buyers:new int[]{2,5,12}) {
                List<Lab.Event> events=Collections.synchronizedList(new ArrayList<>());
                var result=lab.run(strategy,buyers,20,events::add);
                int expected=strategy==Lab.Strategy.unsafe?buyers:1;
                check(result.sold()==expected,strategy+": expected "+expected+" sales, got "+result.sold());
                check(result.remaining()==0,"Inventory must finish at zero");
                check(result.errors()==0,"Unexpected transaction errors");
                check(result.rejected()==buyers-expected,"Incorrect rejection count");
                check(events.stream().filter(e->e.phase().equals("committed")).count()==result.sold(),"Commit events must match stored orders");
                check(events.stream().filter(e->e.phase().equals("rejected")).count()==result.rejected(),"Rejection events must match rollbacks");
                for(int i=0;i<events.size();i++) {
                    check(events.get(i).sequence()==i+1,"Event sequence must be monotonic");
                    if(i>0)check(events.get(i).elapsedMs()>=events.get(i-1).elapsedMs(),"Event clock must be monotonic");
                }
                if(strategy==Lab.Strategy.unsafe || strategy==Lab.Strategy.optimistic) {
                    int lastRead=0,firstWrite=Integer.MAX_VALUE;
                    for(var e:events) {
                        if(e.phase().equals("read")) {lastRead=e.sequence();check(e.message().contains("remaining=1"),"Read barrier must expose the same snapshot");}
                        if(e.phase().equals("write"))firstWrite=Math.min(firstWrite,e.sequence());
                    }
                    check(lastRead<firstWrite,"All coordinated reads must precede writes");
                }
                System.out.println("PASS "+strategy+" / "+buyers+" buyers → "+result.sold()+" bookings");passed++;
            }
        }
        try(var pool=Executors.newVirtualThreadPerTaskExecutor()) {
            var a=pool.submit(()->lab.run(Lab.Strategy.atomic,12,10,e->{}));
            var b=pool.submit(()->lab.run(Lab.Strategy.pessimistic,12,10,e->{}));
            var ar=a.get();var br=b.get();
            check(ar.sold()==1&&br.sold()==1,"Concurrent experiments must not share inventory");
            check(!ar.runId().equals(br.runId()),"Run IDs must differ");passed++;
            System.out.println("PASS concurrent experiment isolation");
        }
        for(int buyers:new int[]{1,13}) {
            try {lab.run(Lab.Strategy.atomic,buyers,0,e->{});throw new AssertionError("Invalid buyer count accepted");}
            catch(IllegalArgumentException expected){passed++;}
        }
        try {lab.run(Lab.Strategy.atomic,2,1201,e->{});throw new AssertionError("Invalid delay accepted");}
        catch(IllegalArgumentException expected){passed++;}
        System.out.println("All "+passed+" PostgreSQL integration checks passed.");
    }
}
