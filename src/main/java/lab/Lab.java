package lab;

import java.sql.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;

/** Each buyer owns a JDBC connection and transaction. No simulated sales. */
public final class Lab {
    public enum Strategy { unsafe, atomic, optimistic, pessimistic }
    public record Event(int sequence, int buyer, String phase, String message, long elapsedMs) {}
    public record Result(String runId, Strategy strategy, int buyers, int sold, int remaining,
                         int rejected, int errors, long durationMs) {}
    @FunctionalInterface public interface Listener { void onEvent(Event event); }
    private final String url, user, password;

    public Lab(String url, String user, String password) {
        this.url = url; this.user = user; this.password = password;
    }
    private Connection connection() throws SQLException {
        return DriverManager.getConnection(url, user, password);
    }
    public void initialize() throws SQLException {
        try (var c = connection(); var s = c.createStatement()) {
            s.execute("CREATE TABLE IF NOT EXISTS lab_inventory (run_id UUID PRIMARY KEY, remaining INT NOT NULL, version INT NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now())");
            // Deliberately no unique ticket constraint: the experiment compares application strategies.
            s.execute("CREATE TABLE IF NOT EXISTS lab_orders (run_id UUID REFERENCES lab_inventory(run_id) ON DELETE CASCADE, buyer INT NOT NULL, PRIMARY KEY(run_id,buyer))");
            s.executeUpdate("DELETE FROM lab_inventory WHERE created_at < now() - INTERVAL '1 day'");
        }
    }
    public boolean healthy() {
        try (var c = connection()) { return c.isValid(2); } catch (SQLException e) { return false; }
    }
    public Result run(Strategy strategy, int buyers, int delayMs, Listener listener) throws Exception {
        if (buyers < 2 || buyers > 12 || delayMs < 0 || delayMs > 1200) throw new IllegalArgumentException("Use 2–12 buyers and 0–1200 ms delay");
        UUID id = UUID.randomUUID();
        try (var c = connection(); var s = c.prepareStatement("INSERT INTO lab_inventory(run_id,remaining) VALUES (?,1)")) {
            s.setObject(1, id); s.executeUpdate();
        }
        long start = System.nanoTime();
        AtomicInteger sequence = new AtomicInteger(), errors = new AtomicInteger();
        Object eventLock = new Object();
        class Emitter {
            void send(int buyer, String phase, String message) {
                synchronized(eventLock) {
                    listener.onEvent(new Event(sequence.incrementAndGet(), buyer, phase, message, (System.nanoTime()-start)/1_000_000));
                }
            }
        }
        Emitter emitter = new Emitter();
        // A coordinated start makes the race repeatable. Read barriers only apply to non-locking reads.
        CyclicBarrier startGate = new CyclicBarrier(buyers);
        CyclicBarrier readGate = new CyclicBarrier(buyers);
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<?>> futures = new ArrayList<>();
            for (int i = 1; i <= buyers; i++) {
                final int buyer = i;
                futures.add(pool.submit(() -> {
                    try (var c = connection()) {
                        c.setAutoCommit(false);
                        c.setTransactionIsolation(Connection.TRANSACTION_READ_COMMITTED);
                        try (var settings = c.createStatement()) {
                            settings.execute("SET LOCAL statement_timeout = '8s'");
                            settings.execute("SET LOCAL lock_timeout = '6s'");
                        }
                        startGate.await(10, TimeUnit.SECONDS);
                        emitter.send(buyer, "begin", "BEGIN · READ COMMITTED");
                        try {
                            boolean won;
                            if (strategy == Strategy.atomic) {
                                emitter.send(buyer, "write", "Conditional UPDATE · database arbitrates");
                                Thread.sleep(delayMs);
                                try (var s = c.prepareStatement("UPDATE lab_inventory SET remaining=remaining-1 WHERE run_id=? AND remaining>0")) {
                                    s.setObject(1,id); won=s.executeUpdate()==1;
                                }
                            } else {
                                boolean locking = strategy == Strategy.pessimistic;
                                if (locking) emitter.send(buyer,"waiting","SELECT FOR UPDATE · requesting row lock");
                                int stock, version;
                                try (var s = c.prepareStatement("SELECT remaining,version FROM lab_inventory WHERE run_id=?" + (locking ? " FOR UPDATE" : ""))) {
                                    s.setObject(1,id);
                                    try (var r=s.executeQuery()) { r.next(); stock=r.getInt(1); version=r.getInt(2); }
                                }
                                emitter.send(buyer, locking ? "locked" : "read", "Read remaining="+stock+" · version="+version+(locking ? " · lock acquired" : ""));
                                if (!locking) readGate.await(10,TimeUnit.SECONDS);
                                won = stock > 0;
                                if (won) {
                                    Thread.sleep(delayMs);
                                    String sql = strategy == Strategy.optimistic
                                        ? "UPDATE lab_inventory SET remaining=?,version=version+1 WHERE run_id=? AND version=?"
                                        : "UPDATE lab_inventory SET remaining=? WHERE run_id=?";
                                    emitter.send(buyer,"write", strategy==Strategy.optimistic ? "Compare version and update" : "Write remaining="+(stock-1));
                                    try(var s=c.prepareStatement(sql)) {
                                        s.setInt(1,stock-1); s.setObject(2,id);
                                        if(strategy==Strategy.optimistic) s.setInt(3,version);
                                        won=s.executeUpdate()==1;
                                    }
                                }
                            }
                            if (won) {
                                try(var s=c.prepareStatement("INSERT INTO lab_orders(run_id,buyer) VALUES (?,?)")) {
                                    s.setObject(1,id); s.setInt(2,buyer); s.executeUpdate();
                                }
                                c.commit();
                                emitter.send(buyer,"committed","COMMIT · ticket booked");
                            } else {
                                c.rollback();
                                emitter.send(buyer,"rejected",strategy==Strategy.optimistic ? "ROLLBACK · version conflict" : "ROLLBACK · sold out");
                            }
                        } catch(Exception e) { c.rollback(); throw e; }
                    } catch(Exception e) {
                        errors.incrementAndGet();
                        emitter.send(buyer,"error","Transaction failed · "+e.getClass().getSimpleName());
                    }
                }));
            }
            for(var future:futures) future.get(25,TimeUnit.SECONDS);
        }
        try(var c=connection(); var s=c.prepareStatement("SELECT remaining,(SELECT count(*) FROM lab_orders WHERE run_id=?) AS sold FROM lab_inventory WHERE run_id=?")) {
            s.setObject(1,id);s.setObject(2,id);
            try(var r=s.executeQuery()) {
                r.next(); int sold=r.getInt("sold");
                return new Result(id.toString(),strategy,buyers,sold,r.getInt("remaining"),buyers-sold-errors.get(),errors.get(),(System.nanoTime()-start)/1_000_000);
            }
        }
    }
}
