package eu.explorerseden.nicecontrolcenter.core;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import eu.explorerseden.nicecontrolcenter.NiceControlCenter;

/**
 * Writes data files on one background thread, so the server thread never waits for the disk. Each write goes to a
 * temporary file first and replaces the real one in one step, like before. A newer write for a file that's still
 * waiting replaces the older one; {@link #flush} waits for everything (server stop).
 */
public final class AsyncFiles {
	private static final Map<Path, String> pending = new ConcurrentHashMap<>();
	private static final ExecutorService WRITER = Executors.newSingleThreadExecutor(r -> {
		Thread t = new Thread(r, "Nice Control Center File Writer");
		t.setDaemon(true);
		return t;
	});

	private AsyncFiles() {
	}

	public static void write(Path file, String content) {
		if (pending.put(file, content) != null) return;
		WRITER.execute(() -> {
			String latest = pending.remove(file);
			if (latest == null) return;
			try {
				writeNow(file, latest);
			} catch (IOException e) {
				NiceControlCenter.LOGGER.warn("Files: couldn't save {}: {}", file, e.toString());
			}
		});
	}

	/**
	 * Whether this thread may wait for the disk to confirm a write. Not the server thread: a slow disk
	 * would stall the game until the watchdog stops the server. The replace-in-one-step alone already
	 * keeps files whole when the process dies; the wait only adds safety against a power cut.
	 */
	public static boolean mayWaitForDisk() {
		return !"Server thread".equals(Thread.currentThread().getName());
	}

	/**
	 * Gives a temp file the permissions of the file it replaces (rw-r--r-- for a new one): a temp
	 * file starts as owner-only, which would lock out other users that read the file.
	 */
	public static void matchPermissions(Path tmp, Path file) {
		try {
			java.util.Set<java.nio.file.attribute.PosixFilePermission> perms = Files.exists(file)
					? Files.getPosixFilePermissions(file)
					: java.nio.file.attribute.PosixFilePermissions.fromString("rw-r--r--");
			Files.setPosixFilePermissions(tmp, perms);
		} catch (UnsupportedOperationException | IOException e) {
			// Not a POSIX file system (Windows): the temp file has the folder's defaults already.
		}
	}

	/** Waits (up to 15 seconds) until every queued write is on disk. */
	public static void flush() {
		try {
			WRITER.submit(() -> { }).get(15, TimeUnit.SECONDS);
		} catch (Exception e) {
			NiceControlCenter.LOGGER.warn("Files: waiting for files to be saved: {}", e.toString());
		}
	}

	public static void writeNow(Path file, String content) throws IOException {
		Path dir = file.toAbsolutePath().getParent();
		Files.createDirectories(dir);
		// Its own temp name, so two threads saving the same file never write into one temp file.
		Path tmp = Files.createTempFile(dir, file.getFileName() + ".", ".tmp");
		try {
			matchPermissions(tmp, file);
			try (FileChannel ch = FileChannel.open(tmp, StandardOpenOption.WRITE, StandardOpenOption.TRUNCATE_EXISTING)) {
				ByteBuffer buf = ByteBuffer.wrap(content.getBytes(StandardCharsets.UTF_8));
				while (buf.hasRemaining()) ch.write(buf);
				if (mayWaitForDisk()) ch.force(true);
			}
			try {
				Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
			} catch (AtomicMoveNotSupportedException e) {
				Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING);
			}
		} finally {
			Files.deleteIfExists(tmp);
		}
	}
}
