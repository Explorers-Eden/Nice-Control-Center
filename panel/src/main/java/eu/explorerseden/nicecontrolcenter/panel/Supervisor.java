package eu.explorerseden.nicecontrolcenter.panel;

import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * Runs the Minecraft server as a child process: start, graceful stop, console in and out, and crash
 * recovery with backoff. One server per panel.
 */
public final class Supervisor {
	public enum State { STOPPED, STARTING, RUNNING, STOPPING, CRASHED }

	/** Waits before restarting after the 1st, 2nd, 3rd and later crash in a row. */
	private static final long[] BACKOFF_SECONDS = { 10, 30, 120, 600 };
	private static final int CRASH_LIMIT = 5;
	private static final long CRASH_WINDOW_MS = 15 * 60_000;
	private static final int KEEP_LINES = 2000;
	private static final Pattern ANSI = Pattern.compile("\u001B\\[[0-9;?]*[ -/]*[@-~]");
	/** Vanilla's "Done (4.321s)! For help, type "help"" marks the end of startup. */
	private static final Pattern DONE = Pattern.compile("Done \\([0-9.,]+s\\)!");
	/**
	 * The stop command's own feedback, from the console ("]: System chat: Stopping the server" in 26.x,
	 * "]: Stopping the server" before) or a player ("]: [Name: Stopping the server]"). Not "Stopping
	 * server", which vanilla also logs after a crash.
	 */
	private static final Pattern STOP_COMMAND = Pattern.compile("]: (?:System chat: )?(?:\\[[^\\]:]+: )?Stopping the server]?$");

	private final Path serverDir;
	private final Supplier<PanelSettings> settings;
	private final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor(r -> {
		Thread t = new Thread(r, "supervisor-timer");
		t.setDaemon(true);
		return t;
	});
	private final Deque<String> lines = new ArrayDeque<>();
	private final List<Consumer<String>> listeners = new CopyOnWriteArrayList<>();
	private final List<Long> crashes = new ArrayList<>();

	private State state = State.STOPPED;
	private Process process;
	private BufferedWriter stdin;
	private boolean stopRequested;
	private boolean restartAfterStop;
	private long startedAt;
	private long runningSince;
	private Integer lastExitCode;
	private String message = "";
	private long nextRestartAt;
	private ScheduledFuture<?> pending;
	private Supplier<List<String>> extraFlags = List::of;
	private String hidden;
	private final List<BeforeStart> beforeStart = new java.util.concurrent.CopyOnWriteArrayList<>();
	/** Set while something works on the world files (trim); the server can't start meanwhile. */
	private volatile String lock;

	public void lock(String why) {
		lock = why;
	}

	public void unlock() {
		lock = null;
	}

	/** Runs right before the server starts, e.g. to install or update the companion mod. */
	public interface BeforeStart {
		void run(Consumer<String> log);
	}

	public Supervisor(Path serverDir, Supplier<PanelSettings> settings) {
		this.serverDir = serverDir;
		this.settings = settings;
	}

	/** Flags the panel adds to every start; secret is masked in the console. */
	public void panelFlags(Supplier<List<String>> flags, String secret) {
		this.extraFlags = flags;
		this.hidden = secret;
	}

	/** Runs before every start, in the order added. */
	public void beforeStart(BeforeStart hook) {
		beforeStart.add(hook);
	}

	/** Asked once on the next start: true means it takes the start over (a scheduled update) and start() does nothing. */
	private volatile java.util.function.BooleanSupplier takeover;

	public void takeOverNextStart(java.util.function.BooleanSupplier t) {
		takeover = t;
	}

	// ── Control ────────────────────────────────────────────────────────────

	/** Returns an error message, or null when the server is starting. */
	public synchronized String start() {
		if (state == State.STARTING || state == State.RUNNING || state == State.STOPPING) return "The server is already " + state.name().toLowerCase() + ".";
		cancelPending();
		if (lock != null) return lock;
		java.util.function.BooleanSupplier t = takeover;
		if (t != null) {
			takeover = null;
			if (t.getAsBoolean()) {
				panelLine("Applying the scheduled update before starting");
				return null;
			}
		}
		PanelSettings s = settings.get();
		String problem = checkReady(s);
		if (problem != null) {
			message = problem;
			return problem;
		}
		for (BeforeStart hook : beforeStart) hook.run(this::panelLine);
		List<String> cmd = JvmFlags.command(s, extraFlags.get());
		try {
			process = new ProcessBuilder(cmd).directory(serverDir.toFile()).redirectErrorStream(true).start();
		} catch (IOException e) {
			message = "Could not start java: " + e.getMessage();
			return message;
		}
		stdin = new BufferedWriter(new OutputStreamWriter(process.getOutputStream(), StandardCharsets.UTF_8));
		state = State.STARTING;
		stopRequested = false;
		restartAfterStop = false;
		startedAt = System.currentTimeMillis();
		runningSince = 0;
		lastExitCode = null;
		message = "";
		String shown = String.join(" ", cmd);
		panelLine("Starting: " + (hidden == null ? shown : shown.replace(hidden, "***")));
		Process p = process;
		Thread reader = new Thread(() -> pump(p), "server-output");
		reader.setDaemon(true);
		reader.start();
		return null;
	}

	/** When the server process last wrote a console line. */
	private volatile long lastOutputAt;

	/** Sends "stop" and escalates if the server doesn't exit in time. */
	public synchronized String stop() {
		cancelPending();
		if (state == State.CRASHED) {
			state = State.STOPPED;
			message = "";
			return null;
		}
		if (state != State.STARTING && state != State.RUNNING) return state == State.STOPPING ? null : "The server isn't running.";
		stopRequested = true;
		state = State.STOPPING;
		panelLine("Stopping the server");
		send("stop");
		Process p = process;
		long timeout = settings.get().stopTimeoutSeconds;
		long since = System.currentTimeMillis();
		timer.schedule(() -> escalate(p, timeout, since, false), timeout, TimeUnit.SECONDS);
		return null;
	}

	/** Seconds without console output after which a stopping server counts as stuck. */
	private static final long QUIET_SECONDS = 20;

	/**
	 * Escalates a stop that takes too long, but not while the server still writes to its console
	 * (saving chunks and data): a kill in the middle of a save leaves files cut short. Waits at most
	 * three times the stop timeout before SIGTERM, and at most a minute more before the kill.
	 */
	private void escalate(Process p, long timeout, long since, boolean termSent) {
		if (!p.isAlive()) return;
		long now = System.currentTimeMillis();
		boolean busy = now - lastOutputAt < QUIET_SECONDS * 1000;
		if (!termSent) {
			if (busy && now - since < timeout * 3000) {
				timer.schedule(() -> escalate(p, timeout, since, false), 10, TimeUnit.SECONDS);
				return;
			}
			panelLine("Still running after " + (now - since) / 1000 + " s, sending SIGTERM");
			p.destroy();
			long termAt = System.currentTimeMillis();
			timer.schedule(() -> escalate(p, timeout, termAt, true), 15, TimeUnit.SECONDS);
			return;
		}
		if (busy && now - since < 60_000) {
			timer.schedule(() -> escalate(p, timeout, since, true), 10, TimeUnit.SECONDS);
			return;
		}
		panelLine("Still running, killing the process");
		p.destroyForcibly();
	}

	/** Longest a clean stop can take before the process is killed, see escalate. */
	long longestStopSeconds() {
		return settings.get().stopTimeoutSeconds * 3L + 75;
	}

	public synchronized String restart() {
		if (state != State.STARTING && state != State.RUNNING) return start();
		String error = stop();
		if (error == null) restartAfterStop = true;
		return error;
	}

	/** Last resort: kills the process without saving. */
	public synchronized String kill() {
		cancelPending();
		if (process == null || !process.isAlive()) return "The server isn't running.";
		stopRequested = true;
		state = State.STOPPING;
		panelLine("Killing the server process");
		process.destroyForcibly();
		return null;
	}

	/** Writes a console command to the server's stdin. */
	public synchronized String command(String command) {
		String line = command.replaceAll("[\\r\\n]+", " ").strip();
		if (line.startsWith("/")) line = line.substring(1);
		if (line.isEmpty()) return "Empty command.";
		if (state != State.STARTING && state != State.RUNNING) return "The server isn't running.";
		addLine(stamp() + "> " + line);
		return send(line) ? null : "Could not reach the server's console.";
	}

	/** Container shutdown: stop gracefully and wait for the process to exit. */
	public void shutdown() {
		Process p;
		synchronized (this) {
			cancelPending();
			p = process;
			if (p == null || !p.isAlive()) return;
			if (state != State.STOPPING) stop();
		}
		try {
			p.waitFor(longestStopSeconds(), TimeUnit.SECONDS);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		}
	}

	// ── Status and console ─────────────────────────────────────────────────

	public synchronized Map<String, Object> status() {
		Map<String, Object> out = new LinkedHashMap<>();
		out.put("state", state.name());
		out.put("message", message);
		out.put("pid", process != null && process.isAlive() ? process.pid() : null);
		out.put("startedAt", state == State.STOPPED || state == State.CRASHED ? 0 : startedAt);
		out.put("runningSince", runningSince);
		out.put("lastExitCode", lastExitCode);
		out.put("nextRestartAt", pending != null ? nextRestartAt : 0);
		pruneCrashes();
		out.put("recentCrashes", crashes.size());
		out.put("ready", checkReady(settings.get()));
		return out;
	}

	public synchronized List<String> history() {
		return new ArrayList<>(lines);
	}

	public synchronized State state() {
		return state;
	}

	public boolean running() {
		State st = state();
		return st == State.RUNNING || st == State.STARTING;
	}

	/** Waits until the server reaches one of the states. Returns false on timeout. */
	public boolean awaitState(long timeoutMs, State... wanted) throws InterruptedException {
		long until = System.currentTimeMillis() + timeoutMs;
		java.util.Set<State> set = java.util.EnumSet.copyOf(java.util.List.of(wanted));
		while (System.currentTimeMillis() < until) {
			if (set.contains(state())) return true;
			Thread.sleep(250);
		}
		return set.contains(state());
	}

	/**
	 * Sends a command and waits for a console line matching the pattern (e.g. "Saved the game" after
	 * save-all). Returns false if the line didn't come in time. Not shown as typed by a user.
	 */
	public boolean commandAndWait(String command, Pattern expect, long timeoutMs) throws InterruptedException {
		java.util.concurrent.CountDownLatch seen = new java.util.concurrent.CountDownLatch(1);
		Consumer<String> listener = line -> {
			if (expect.matcher(line).find()) seen.countDown();
		};
		listen(listener);
		try {
			synchronized (this) {
				if (state != State.RUNNING && state != State.STARTING) return false;
				if (!send(command)) return false;
			}
			return seen.await(timeoutMs, TimeUnit.MILLISECONDS);
		} finally {
			unlisten(listener);
		}
	}

	/** A command from the panel itself (scheduler, backups), without the "> " echo. */
	public synchronized boolean quietCommand(String command) {
		return (state == State.RUNNING || state == State.STARTING) && send(command);
	}

	/** A note from the panel in the console. */
	public void note(String text) {
		panelLine(text);
	}

	public void listen(Consumer<String> listener) {
		listeners.add(listener);
	}

	public void unlisten(Consumer<String> listener) {
		listeners.remove(listener);
	}

	// ── Internals ──────────────────────────────────────────────────────────

	private String checkReady(PanelSettings s) {
		if (!Files.isRegularFile(serverDir.resolve(s.serverJar))) {
			// Fabric's launcher from fabricmc.net is called fabric-server-mc.<version>-loader.<version>-launcher.<version>.jar.
			try (Stream<Path> files = Files.list(serverDir)) {
				String found = files.map(f -> f.getFileName().toString()).filter(n -> n.startsWith("fabric-server") && n.endsWith(".jar")).sorted().findFirst().orElse(null);
				if (found != null) return "No " + s.serverJar + " in the server folder, but there is " + found + ". Set it as the server jar under Startup & Java.";
			} catch (IOException e) {
				// Fall through to the plain message.
			}
			return "No " + s.serverJar + " in the server folder yet.";
		}
		if (!eulaAccepted()) return "The Minecraft EULA hasn't been accepted yet.";
		return null;
	}

	public boolean eulaAccepted() {
		try {
			return Files.readAllLines(serverDir.resolve("eula.txt")).stream().anyMatch(l -> l.strip().equalsIgnoreCase("eula=true"));
		} catch (IOException e) {
			return false;
		}
	}

	public void acceptEula() throws IOException {
		AtomicFiles.writeString(serverDir.resolve("eula.txt"),
				"# Accepted in the Nice Control Center panel (https://aka.ms/MinecraftEULA)\neula=true\n", StandardCharsets.UTF_8);
	}

	private void pump(Process p) {
		try (BufferedReader in = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
			String line;
			while ((line = in.readLine()) != null) {
				line = ANSI.matcher(line).replaceAll("");
				lastOutputAt = System.currentTimeMillis();
				addLine(line);
				if (DONE.matcher(line).find()) {
					synchronized (this) {
						if (process == p && state == State.STARTING) {
							state = State.RUNNING;
							runningSince = System.currentTimeMillis();
						} else if (process == p && state == State.STOPPING) {
							// Stopped while starting: 26.4 can turn console commands away until now.
							send("stop");
						}
					}
				} else if (STOP_COMMAND.matcher(line).find()) {
					// Someone typed stop in the console or in game: a wanted stop, not a crash to restart from.
					synchronized (this) {
						if (process == p && !stopRequested) {
							stopRequested = true;
							state = State.STOPPING;
						}
					}
				}
			}
		} catch (IOException e) {
			// The stream closes when the process exits.
		}
		int code;
		try {
			code = p.waitFor();
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			return;
		}
		exited(p, code);
	}

	private synchronized void exited(Process p, int code) {
		if (process != p) return;
		process = null;
		stdin = null;
		lastExitCode = code;
		if (stopRequested) {
			state = State.STOPPED;
			panelLine("Server stopped (exit code " + code + ")");
			if (restartAfterStop) {
				restartAfterStop = false;
				String error = start();
				if (error != null) panelLine("Restart failed: " + error);
			}
			return;
		}
		String report = newestCrashReport();
		lastCrashReport = report == null ? null : serverDir.resolve("crash-reports").resolve(report);
		state = State.CRASHED;
		crashes.add(System.currentTimeMillis());
		pruneCrashes();
		message = "The server exited unexpectedly (exit code " + code + ")" + (report != null ? ", crash report " + report : "") + ".";
		panelLine(message);
		if (!settings.get().autoRestart) return;
		if (crashes.size() >= CRASH_LIMIT) {
			message += " It crashed " + crashes.size() + " times in 15 minutes, so it won't be restarted automatically.";
			panelLine("Giving up on automatic restarts after " + crashes.size() + " crashes in 15 minutes");
			return;
		}
		long delay = BACKOFF_SECONDS[Math.min(crashes.size(), BACKOFF_SECONDS.length) - 1];
		nextRestartAt = System.currentTimeMillis() + delay * 1000;
		panelLine("Restarting in " + delay + " s");
		pending = timer.schedule(() -> {
			synchronized (this) {
				pending = null;
				String error = start();
				if (error != null) panelLine("Automatic restart failed: " + error);
			}
		}, delay, TimeUnit.SECONDS);
	}

	private volatile Path lastCrashReport;

	/** The crash report of the last crash, if Minecraft wrote one. */
	Path lastCrashReport() {
		return lastCrashReport;
	}

	Path serverDir() {
		return serverDir;
	}

	private String newestCrashReport() {
		Path dir = serverDir.resolve("crash-reports");
		if (!Files.isDirectory(dir)) return null;
		try (Stream<Path> files = Files.list(dir)) {
			return files.filter(f -> {
				try {
					return Files.getLastModifiedTime(f).toMillis() >= startedAt;
				} catch (IOException e) {
					return false;
				}
			}).map(f -> f.getFileName().toString()).max(String::compareTo).orElse(null);
		} catch (IOException e) {
			return null;
		}
	}

	private void pruneCrashes() {
		long cutoff = System.currentTimeMillis() - CRASH_WINDOW_MS;
		crashes.removeIf(t -> t < cutoff);
	}

	private void cancelPending() {
		if (pending != null) {
			pending.cancel(false);
			pending = null;
		}
	}

	private boolean send(String line) {
		if (stdin == null) return false;
		try {
			stdin.write(line);
			stdin.newLine();
			stdin.flush();
			return true;
		} catch (IOException e) {
			return false;
		}
	}

	/** The panel's own notes in the console, marked so the UI can tell them apart. */
	private void panelLine(String text) {
		addLine(stamp() + "[panel] " + text);
	}

	/** "[14:03:22] " like the server's own log lines (same clock: the container's time zone). */
	private static String stamp() {
		return "[" + java.time.LocalTime.now().format(STAMP) + "] ";
	}

	private static final java.time.format.DateTimeFormatter STAMP = java.time.format.DateTimeFormatter.ofPattern("HH:mm:ss");

	private void addLine(String line) {
		synchronized (this) {
			lines.addLast(line);
			while (lines.size() > KEEP_LINES) lines.removeFirst();
		}
		for (Consumer<String> listener : listeners) {
			try {
				listener.accept(line);
			} catch (RuntimeException e) {
				listeners.remove(listener);
			}
		}
	}
}
