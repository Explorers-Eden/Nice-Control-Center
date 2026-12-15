package eu.explorerseden.nicecontrolcenter.panel;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.List;

/**
 * Writes a file so that it is never left half written: the bytes go to a temp file next to it, are
 * flushed to disk, and then replace the file in one move. A crash or a kill in the middle leaves the
 * old file as it was.
 */
final class AtomicFiles {
	private AtomicFiles() {}

	static void writeString(Path file, String text) throws IOException {
		write(file, text.getBytes(StandardCharsets.UTF_8));
	}

	static void writeString(Path file, String text, Charset charset) throws IOException {
		write(file, text.getBytes(charset));
	}

	/** Lines with a line break after each, like Files.write(path, lines, charset). */
	static void write(Path file, List<String> lines, Charset charset) throws IOException {
		StringBuilder b = new StringBuilder();
		for (String line : lines) b.append(line).append(System.lineSeparator());
		write(file, b.toString().getBytes(charset));
	}

	static void write(Path file, byte[] bytes) throws IOException {
		Path dir = file.toAbsolutePath().getParent();
		if (dir != null) Files.createDirectories(dir);
		Path tmp = Files.createTempFile(dir, file.getFileName() + ".", ".tmp");
		try {
			matchPermissions(tmp, file);
			try (FileChannel ch = FileChannel.open(tmp, StandardOpenOption.WRITE, StandardOpenOption.TRUNCATE_EXISTING)) {
				ByteBuffer buf = ByteBuffer.wrap(bytes);
				while (buf.hasRemaining()) ch.write(buf);
				ch.force(true);
			}
			move(tmp, file);
		} finally {
			Files.deleteIfExists(tmp);
		}
	}

	/**
	 * Gives a temp file the permissions of the file it replaces (rw-r--r-- for a new one): a temp
	 * file starts as owner-only, which would lock out other users that read the file.
	 */
	static void matchPermissions(Path tmp, Path file) {
		try {
			java.util.Set<java.nio.file.attribute.PosixFilePermission> perms = Files.exists(file)
					? Files.getPosixFilePermissions(file)
					: java.nio.file.attribute.PosixFilePermissions.fromString("rw-r--r--");
			Files.setPosixFilePermissions(tmp, perms);
		} catch (UnsupportedOperationException | IOException e) {
			// Not a POSIX file system (Windows): the temp file has the folder's defaults already.
		}
	}

	private static void move(Path tmp, Path file) throws IOException {
		try {
			Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
		} catch (AtomicMoveNotSupportedException e) {
			Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING);
		}
	}
}
