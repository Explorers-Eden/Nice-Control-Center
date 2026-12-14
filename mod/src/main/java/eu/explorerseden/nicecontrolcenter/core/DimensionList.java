package eu.explorerseden.nicecontrolcenter.core;

import com.google.gson.GsonBuilder;
import eu.explorerseden.nicecontrolcenter.NiceControlCenter;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.dimension.DimensionType;
import net.minecraft.world.level.storage.LevelResource;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Under the panel: writes the dimensions this start loaded, with their folders, to
 * nicecontrolcenter/dimensions.json. The panel's Clean up page offers only dimension folders that
 * are not in it, so a dimension of a mod or pack that is gone can be cleared out.
 */
public final class DimensionList {
	private DimensionList() {
	}

	public static void write(MinecraftServer server) {
		if (!eu.explorerseden.nicecontrolcenter.web.PanelMode.active()) return;
		Path root = server.getServerDirectory().toAbsolutePath().normalize();
		Path world = server.getWorldPath(LevelResource.ROOT).toAbsolutePath().normalize();
		List<Map<String, String>> dims = new ArrayList<>();
		for (ServerLevel level : server.getAllLevels()) {
			Map<String, String> d = new LinkedHashMap<>();
			d.put("id", level.dimension().identifier().toString());
			Path folder = DimensionType.getStorageFolder(level.dimension(), world).toAbsolutePath().normalize();
			d.put("folder", (folder.startsWith(root) ? root.relativize(folder) : folder).toString().replace('\\', '/'));
			dims.add(d);
		}
		Map<String, Object> out = new LinkedHashMap<>();
		out.put("time", System.currentTimeMillis());
		out.put("world", (world.startsWith(root) ? root.relativize(world) : world).toString().replace('\\', '/'));
		out.put("dimensions", dims);
		Path file = root.resolve("nicecontrolcenter").resolve("dimensions.json");
		try {
			Files.createDirectories(file.getParent());
			Path tmp = file.resolveSibling("dimensions.json.tmp");
			Files.writeString(tmp, new GsonBuilder().setPrettyPrinting().create().toJson(out), StandardCharsets.UTF_8);
			Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
		} catch (IOException e) {
			NiceControlCenter.LOGGER.warn("Setup: couldn't write the dimension list for the panel: {}", e.getMessage());
		}
	}
}
