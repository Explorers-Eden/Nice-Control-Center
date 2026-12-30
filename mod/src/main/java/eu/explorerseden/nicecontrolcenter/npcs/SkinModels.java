package eu.explorerseden.nicecontrolcenter.npcs;

import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Duration;
import java.util.Base64;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.imageio.ImageIO;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.google.gson.reflect.TypeToken;

import eu.explorerseden.nicecontrolcenter.Json;
import eu.explorerseden.nicecontrolcenter.NiceControlCenter;
import eu.explorerseden.nicecontrolcenter.Pets;
import net.fabricmc.loader.api.FabricLoader;

/**
 * Whether a skin has slim (3 pixel) or wide (4 pixel) arms. A texture value says so only when it's slim and comes from
 * Mojang; links, hashes and many copied values don't, and clients then show slim skins on the wide body. So the skin's
 * picture is looked at: slim ones leave the last columns of each arm empty. Once per skin (its picture never changes),
 * kept in nicecontrolcenter/skin-models.json.
 */
public final class SkinModels {
	private static final long RETRY_MS = 10 * 60_000;
	private static final Map<String, String> known = new ConcurrentHashMap<>();
	/** Being looked at, or failed → when it can be tried again. */
	private static final Map<String, Long> waiting = new ConcurrentHashMap<>();
	private static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
	private static final ExecutorService WORKER = Executors.newSingleThreadExecutor(r -> {
		Thread t = new Thread(r, "Nice Control Center Skins");
		t.setDaemon(true);
		return t;
	});
	private static boolean loaded;

	private SkinModels() {
	}

	/** "slim" or "wide" for a texture value; null while that isn't known yet (it's looked up in the background). */
	public static String of(String texture) {
		String hash = Pets.skinHash(texture);
		if (hash == null) return null;
		if (saysSlim(texture)) return "slim";
		load();
		String model = known.get(hash);
		if (model != null) return model;
		long now = System.currentTimeMillis();
		Long again = waiting.get(hash);
		if (again != null && now < again) return null;
		waiting.put(hash, Long.MAX_VALUE);
		WORKER.execute(() -> look(hash));
		return null;
	}

	/** The profile's "model" for a summon command (",model:\"slim\""), or nothing while it isn't known. */
	public static String nbt(String texture) {
		String model = of(texture);
		return model == null ? "" : ",model:\"" + model + "\"";
	}

	private static boolean saysSlim(String texture) {
		try {
			JsonObject skin = JsonParser.parseString(new String(Base64.getDecoder().decode(texture.strip()), StandardCharsets.UTF_8))
					.getAsJsonObject().getAsJsonObject("textures").getAsJsonObject("SKIN");
			return skin.has("metadata") && "slim".equals(skin.getAsJsonObject("metadata").get("model").getAsString());
		} catch (RuntimeException e) {
			return false;
		}
	}

	private static void look(String hash) {
		try {
			HttpResponse<byte[]> r = HTTP.send(HttpRequest.newBuilder(URI.create("https://textures.minecraft.net/texture/" + hash))
					.timeout(Duration.ofSeconds(20)).GET().build(), HttpResponse.BodyHandlers.ofByteArray());
			if (r.statusCode() != 200) throw new IOException("HTTP " + r.statusCode());
			BufferedImage img = ImageIO.read(new ByteArrayInputStream(r.body()));
			if (img == null) throw new IOException("not a picture");
			known.put(hash, slim(img) ? "slim" : "wide");
			waiting.remove(hash);
			save();
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		} catch (IOException | RuntimeException | LinkageError e) {
			waiting.put(hash, System.currentTimeMillis() + RETRY_MS);
			NiceControlCenter.LOGGER.debug("NPCs: couldn't look at the skin {}: {}", hash, e.toString());
		}
	}

	/** Slim: the columns only wide arms have are empty on both arms (old 64x32 skins are always wide). */
	static boolean slim(BufferedImage img) {
		int scale = img.getWidth() / 64;
		if (scale < 1 || img.getHeight() != img.getWidth()) return false;
		return empty(img, 54 * scale, 20 * scale, 2 * scale, 12 * scale, scale) && empty(img, 46 * scale, 52 * scale, 2 * scale, 12 * scale, scale);
	}

	/** See-through, or the one colour the picture's never used corner is filled with. */
	private static boolean empty(BufferedImage img, int x0, int y0, int w, int h, int scale) {
		int unused = img.getRGB(60 * scale, 20 * scale);
		for (int x = x0; x < x0 + w; x++) {
			for (int y = y0; y < y0 + h; y++) {
				int c = img.getRGB(x, y);
				if (c >>> 24 != 0 && c != unused) return false;
			}
		}
		return true;
	}

	private static Path file() {
		return FabricLoader.getInstance().getGameDir().resolve("nicecontrolcenter").resolve("skin-models.json");
	}

	private static synchronized void load() {
		if (loaded) return;
		loaded = true;
		try {
			if (!Files.exists(file())) return;
			Map<String, String> saved = Json.GSON.fromJson(Files.readString(file()), new TypeToken<Map<String, String>>() { }.getType());
			if (saved != null) saved.forEach((k, v) -> {
				if ("slim".equals(v) || "wide".equals(v)) known.put(k, v);
			});
		} catch (IOException | RuntimeException e) {
			NiceControlCenter.LOGGER.warn("NPCs: could not read the skin shapes (they're looked up again): {}", e.getMessage());
		}
	}

	private static void save() {
		try {
			Files.createDirectories(file().getParent());
			Path tmp = file().resolveSibling("skin-models.json.tmp");
			Files.writeString(tmp, Json.GSON.toJson(new TreeMap<>(known)), StandardCharsets.UTF_8);
			Files.move(tmp, file(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
		} catch (IOException e) {
			NiceControlCenter.LOGGER.warn("NPCs: could not save the skin shapes: {}", e.getMessage());
		}
	}
}
