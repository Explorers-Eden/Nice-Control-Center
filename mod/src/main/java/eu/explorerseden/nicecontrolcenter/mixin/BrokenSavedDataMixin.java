package eu.explorerseden.nicecontrolcenter.mixin;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;

import org.spongepowered.asm.mixin.Mixin;

import com.llamalad7.mixinextras.injector.wrapmethod.WrapMethod;
import com.llamalad7.mixinextras.injector.wrapoperation.Operation;

import net.minecraft.nbt.CompoundTag;
import net.minecraft.util.datafix.DataFixTypes;
import net.minecraft.world.level.storage.SavedDataStorage;

import eu.explorerseden.nicecontrolcenter.NiceControlCenter;

/**
 * A saved data file Minecraft can't read is replaced by an empty one at the next save. Before that, a copy of the
 * broken file is kept next to it (name.dat.broken-time), so what is still in it can be rescued.
 */
@Mixin(SavedDataStorage.class)
public abstract class BrokenSavedDataMixin {
	@WrapMethod(method = "readTagFromDisk")
	private CompoundTag nicecontrolcenter$keepBroken(Path file, DataFixTypes type, int version, Operation<CompoundTag> original) throws IOException {
		try {
			return original.call(file, type, version);
		} catch (Throwable t) {
			// IOExceptions get here too, though call() doesn't declare them.
			keep(file);
			throw t;
		}
	}

	private static void keep(Path file) {
		try {
			if (!Files.isRegularFile(file)) return;
			Path copy = file.resolveSibling(file.getFileName() + ".broken-" + LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyy-MM-dd_HH-mm-ss")));
			Files.copy(file, copy);
			NiceControlCenter.LOGGER.error("Setup: {} can't be read and Minecraft starts it over empty; the broken file is kept as {}. Restore it from a backup with the server stopped",
					file.getFileName(), copy.getFileName());
		} catch (IOException e) {
			NiceControlCenter.LOGGER.error("Setup: {} can't be read, and keeping a copy failed: {}", file, e.toString());
		}
	}
}
