package eu.explorerseden.nicecontrolcenter.mixin;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;

import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

import net.minecraft.nbt.CompoundTag;
import net.minecraft.nbt.NbtIo;

/**
 * Minecraft writes saved data (scoreboard, command storage, raids, maps …) straight into the real file: it is emptied
 * first and filled after. A server killed in between (a stop that took too long, a crash) leaves it cut off, Minecraft
 * starts over with nothing and saves that. Here the file is written next to it first, flushed to disk and swapped in
 * one step, so an interrupted save leaves the last complete file.
 */
@Mixin(NbtIo.class)
public abstract class SafeNbtWriteMixin {
	@Inject(method = "writeCompressed(Lnet/minecraft/nbt/CompoundTag;Ljava/nio/file/Path;)V", at = @At("HEAD"), cancellable = true)
	private static void nicecontrolcenter$safeWrite(CompoundTag tag, Path path, CallbackInfo ci) throws IOException {
		ByteArrayOutputStream bytes = new ByteArrayOutputStream(8192);
		NbtIo.writeCompressed(tag, bytes);
		Path dir = path.toAbsolutePath().getParent();
		Path tmp = Files.createTempFile(dir, path.getFileName().toString() + ".", ".tmp");
		try {
			eu.explorerseden.nicecontrolcenter.core.AsyncFiles.matchPermissions(tmp, path);
			try (FileChannel channel = FileChannel.open(tmp, StandardOpenOption.WRITE, StandardOpenOption.TRUNCATE_EXISTING)) {
				ByteBuffer buffer = ByteBuffer.wrap(bytes.toByteArray());
				while (buffer.hasRemaining()) channel.write(buffer);
				if (eu.explorerseden.nicecontrolcenter.core.AsyncFiles.mayWaitForDisk()) channel.force(true);
			}
			try {
				Files.move(tmp, path, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
			} catch (AtomicMoveNotSupportedException e) {
				Files.move(tmp, path, StandardCopyOption.REPLACE_EXISTING);
			}
		} finally {
			Files.deleteIfExists(tmp);
		}
		ci.cancel();
	}
}
