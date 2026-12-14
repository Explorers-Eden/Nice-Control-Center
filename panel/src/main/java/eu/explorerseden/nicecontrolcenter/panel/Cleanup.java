package eu.explorerseden.nicecontrolcenter.panel;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.function.Supplier;
import java.util.stream.Stream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipInputStream;

/**
 * Server → Clean up: finds what can go. Nothing is removed here; the page lists it, the admin ticks what goes, and
 * it goes to the trash (ServerFiles.trash). Kinds: leftovers of removed mods (config files and folders, folders in the
 * server folder no installed mod is named like), turned-off mods and packs (.disabled), old update files (the mod's
 * Updates backups, unused server launchers, the panel's update leftovers), the file editor's .bak copies and dimension
 * folders the last start didn't load (the mod writes nicecontrolcenter/dimensions.json at each start).
 */
public final class Cleanup {
	/** forget: dimension ids taken out of world_gen_settings.dat when this item goes. */
	public record Item(String kind, String path, long size, long time, String note, List<String> forget) {
	}

	/** Server folder entries that are Minecraft's, Fabric's, the panel's or the mod's own. */
	private static final Set<String> ROOT_KEEP = Set.of("config", "mods", "logs", "crash-reports", "debug", "libraries", "versions", "nicecontrolcenter",
			"world", "resourcepacks", "datapacks", "backups", "scripts", "defaultconfigs", "kubejs", "local", "cache");
	/** Config names that belong to Fabric or the server itself, whatever is installed. */
	private static final List<String> CONFIG_KEEP = List.of("fabric", "nicecontrolcenter", "nice-control-center", "jvm", "log4j", "minecraft");
	private static final List<String> SIDES = List.of("-client", "_client", "-server", "_server", "-common", "_common", "-mixins", ".mixins", "-mixin", ".mixin");
	private static final java.util.regex.Pattern LAUNCHER = java.util.regex.Pattern.compile("fabric-server-mc\\..+-launcher\\..+\\.jar");

	private final ServerFiles files;
	private final Supplier<String> serverJar;
	private final Supplier<Boolean> updateRunning;
	private volatile java.util.Map<String, Item> lastScan = java.util.Map.of();

	public Cleanup(ServerFiles files, Supplier<String> serverJar, Supplier<Boolean> updateRunning) {
		this.files = files;
		this.serverJar = serverJar;
		this.updateRunning = updateRunning;
	}

	public List<Item> scan() {
		Path root = files.root();
		List<Item> out = new ArrayList<>();
		Set<String> mods = modKeys(root.resolve("mods"));
		leftovers(root, mods, out);
		disabled(root.resolve("mods"), out);
		disabled(root.resolve(files.worldFolder()).resolve("datapacks"), out);
		updates(root, out);
		baks(root, out);
		dimensions(root, mods, out);
		java.util.Map<String, Item> paths = new java.util.HashMap<>();
		for (Item i : out) paths.put(i.path(), i);
		lastScan = paths;
		return out;
	}

	/** Only what the last scan listed can be trashed from this page. */
	public boolean listed(String path) {
		return lastScan.containsKey(path);
	}

	/** The dimension entries to take out of the world settings along with this path, if any. */
	public List<String> forgets(String path) {
		Item i = lastScan.get(path);
		return i == null ? List.of() : i.forget();
	}

	// ── Leftovers of removed mods ───────────────────────────────────────────

	private void leftovers(Path root, Set<String> mods, List<Item> out) {
		if (mods.isEmpty()) return; // Nothing readable in mods/: everything would look like a leftover.
		try (Stream<Path> list = Files.list(root.resolve("config"))) {
			for (Path p : list.sorted().toList()) {
				String name = p.getFileName().toString();
				if (name.startsWith(".") || name.endsWith(".bak") || keepConfig(name) || usedBy(key(name), mods)) continue;
				out.add(item("leftover", p, "No installed mod is named like it"));
			}
		} catch (IOException e) {
			// No config folder.
		}
		try (Stream<Path> list = Files.list(root)) {
			for (Path p : list.sorted().toList()) {
				String name = p.getFileName().toString();
				if (!Files.isDirectory(p) || name.startsWith(".") || ROOT_KEEP.contains(name.toLowerCase(Locale.ROOT)) || name.equals(files.worldFolder())) continue;
				if (Files.exists(p.resolve("level.dat")) || usedBy(key(name), mods)) continue;
				out.add(item("leftover", p, "Folder in the server folder no installed mod is named like"));
			}
		} catch (IOException e) {
			// Unreadable.
		}
	}

	private static boolean keepConfig(String name) {
		String n = name.toLowerCase(Locale.ROOT);
		for (String k : CONFIG_KEEP) if (n.startsWith(k)) return true;
		return false;
	}

	/** "DistantHorizons.toml" → "distanthorizons", "armorposer-common.toml" → "armorposer". */
	static String key(String name) {
		String n = name.toLowerCase(Locale.ROOT);
		for (String ext : List.of(".json5", ".json", ".toml", ".properties", ".yml", ".yaml", ".cfg", ".conf", ".txt", ".ini", ".snbt", ".nbt", ".dat")) {
			if (n.endsWith(ext)) {
				n = n.substring(0, n.length() - ext.length());
				break;
			}
		}
		for (String side : SIDES) if (n.endsWith(side)) n = n.substring(0, n.length() - side.length());
		return n.replaceAll("[^a-z0-9]", "");
	}

	/** Matched loosely, so a config is only called a leftover when nothing installed could be its mod. */
	static boolean usedBy(String key, Set<String> mods) {
		if (key.length() < 3) return true;
		for (String m : mods) {
			if (m.length() < 3) continue;
			if (key.startsWith(m) || m.startsWith(key) || (m.length() >= 5 && key.contains(m)) || (key.length() >= 5 && m.contains(key))) return true;
		}
		return false;
	}

	/** Ids and names of the installed mods, nested ones included, plus what they "provide". */
	static Set<String> modKeys(Path modsDir) {
		Set<String> keys = new HashSet<>();
		try (Stream<Path> list = Files.list(modsDir)) {
			for (Path jar : list.filter(f -> f.getFileName().toString().endsWith(".jar")).toList()) {
				try (ZipFile zip = new ZipFile(jar.toFile())) {
					readMod(zip.getEntry("fabric.mod.json") == null ? null : zip.getInputStream(zip.getEntry("fabric.mod.json")).readAllBytes(), keys);
					for (ZipEntry e : java.util.Collections.list(zip.entries())) {
						if (e.getName().startsWith("META-INF/jars/") && e.getName().endsWith(".jar")) nested(zip.getInputStream(e), keys, 0);
					}
				} catch (IOException | RuntimeException e) {
					// Not a readable jar.
				}
				keys.add(key(jar.getFileName().toString().replaceAll("[-_+]?(mc)?[0-9][0-9.]*.*$", "")));
			}
		} catch (IOException e) {
			// No mods folder.
		}
		keys.remove("");
		return keys;
	}

	private static void nested(InputStream in, Set<String> keys, int depth) throws IOException {
		if (depth > 3) return;
		byte[] jar = in.readAllBytes();
		try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(jar))) {
			for (ZipEntry e; (e = zip.getNextEntry()) != null; ) {
				if (e.getName().equals("fabric.mod.json")) readMod(zip.readAllBytes(), keys);
				else if (e.getName().startsWith("META-INF/jars/") && e.getName().endsWith(".jar")) nested(new ByteArrayInputStream(zip.readAllBytes()), keys, depth + 1);
			}
		}
	}

	private static void readMod(byte[] json, Set<String> keys) {
		if (json == null) return;
		try {
			JsonObject o = JsonParser.parseString(new String(json, StandardCharsets.UTF_8)).getAsJsonObject();
			add(o.get("id"), keys);
			add(o.get("name"), keys);
			if (o.has("id") && o.get("id").getAsString().startsWith("mr_")) keys.add(key(o.get("id").getAsString().substring(3)));
			if (o.has("provides") && o.get("provides").isJsonArray()) for (JsonElement p : o.getAsJsonArray("provides")) add(p, keys);
		} catch (RuntimeException e) {
			// Broken fabric.mod.json.
		}
	}

	private static void add(JsonElement e, Set<String> keys) {
		if (e != null && e.isJsonPrimitive()) keys.add(key(e.getAsString()));
	}

	// ── Turned-off files, old update files, .bak ─────────────────────────────

	private void disabled(Path dir, List<Item> out) {
		try (Stream<Path> list = Files.list(dir)) {
			for (Path p : list.sorted().toList()) {
				if (p.getFileName().toString().endsWith(".disabled")) out.add(item("disabled", p, "Turned off; Minecraft doesn't load it"));
			}
		} catch (IOException e) {
			// Folder missing.
		}
	}

	private void updates(Path root, List<Item> out) {
		// The mod's Updates keeps replaced files per update for /ncc updates rollback.
		Path backups = root.resolve("nicecontrolcenter").resolve("updates").resolve("backup");
		try (Stream<Path> list = Files.list(backups)) {
			List<Path> batches = list.filter(Files::isDirectory).sorted().toList();
			for (int i = 0; i < batches.size(); i++) {
				out.add(item("updates", batches.get(i), i == batches.size() - 1
						? "Files the mod's Updates replaced; the newest set, used by /ncc updates rollback"
						: "Files the mod's Updates replaced (for /ncc updates rollback)"));
			}
		} catch (IOException e) {
			// None.
		}
		// Server launchers of versions the server doesn't use any more.
		// Only when the set server jar is really there: otherwise the launcher in use isn't known.
		String current = serverJar.get();
		if (current != null && !current.isBlank() && Files.isRegularFile(root.resolve(current))) try (Stream<Path> list = Files.list(root)) {
			for (Path p : list.sorted().toList()) {
				String name = p.getFileName().toString();
				if (Files.isRegularFile(p) && LAUNCHER.matcher(name).matches() && !name.equals(current)) out.add(item("updates", p, "Server launcher not in use"));
			}
		} catch (IOException e) {
			// Unreadable.
		}
		// The panel's own update leftovers, when no update is going on.
		if (!updateRunning.get()) {
			for (String name : List.of("update", "update-old")) {
				Path p = root.resolve(ServerFiles.TMP).resolve(name);
				if (Files.isDirectory(p)) out.add(item("updates", p, "Left from a finished Minecraft version update"));
			}
		}
	}

	private void baks(Path root, List<Item> out) {
		for (String dir : List.of("config", ".")) {
			Path start = root.resolve(dir).normalize();
			int depth = dir.equals(".") ? 1 : 8;
			try {
				Files.walkFileTree(start, java.util.EnumSet.noneOf(java.nio.file.FileVisitOption.class), depth, new SimpleFileVisitor<>() {
					@Override
					public FileVisitResult preVisitDirectory(Path d, BasicFileAttributes attrs) {
						return d.getFileName() != null && d.getFileName().toString().startsWith(".") && !d.equals(start) ? FileVisitResult.SKIP_SUBTREE : FileVisitResult.CONTINUE;
					}

					@Override
					public FileVisitResult visitFile(Path f, BasicFileAttributes attrs) {
						if (attrs.isRegularFile() && f.getFileName().toString().endsWith(".bak")) out.add(item("bak", f, "Earlier version kept by the file editor"));
						return FileVisitResult.CONTINUE;
					}

					@Override
					public FileVisitResult visitFileFailed(Path f, IOException e) {
						return FileVisitResult.CONTINUE;
					}
				});
			} catch (IOException e) {
				// Unreadable.
			}
		}
	}

	// ── Dimensions the server no longer has ─────────────────────────────────

	/** When the last start's dimension list was written, 0 without one (mod older than 1.119.0 or never started). */
	public long dimensionsListed() {
		JsonObject list = dimensionList(files.root());
		return list != null && list.has("time") ? list.get("time").getAsLong() : 0;
	}

	private static JsonObject dimensionList(Path root) {
		try {
			return JsonParser.parseString(Files.readString(root.resolve("nicecontrolcenter").resolve("dimensions.json"))).getAsJsonObject();
		} catch (IOException | RuntimeException e) {
			return null;
		}
	}

	private static final Set<String> VANILLA_DIMENSIONS = Set.of("minecraft:overworld", "minecraft:the_nether", "minecraft:the_end");
	private static final java.util.regex.Pattern DIMENSION_FILE = java.util.regex.Pattern.compile("(?:^|/)data/([^/]+)/dimension/(.+)\\.json$");

	private void dimensions(Path root, Set<String> mods, List<Item> out) {
		Path world = root.resolve(files.worldFolder()).normalize();
		Path dimensionsDir = world.resolve("dimensions");
		// Dimensions the world settings keep alive though no mod or data pack defines them any more.
		java.util.Map<Path, String> stale = new java.util.LinkedHashMap<>();
		Set<String> stored = storedDimensions(world);
		if (!stored.isEmpty()) {
			Set<String> defined = definedDimensions(root, world);
			for (String id : stored) {
				if (VANILLA_DIMENSIONS.contains(id) || defined.contains(id)) continue;
				int colon = id.indexOf(':');
				String ns = colon < 0 ? "minecraft" : id.substring(0, colon);
				// A mod of that name may make it in code: left alone.
				if (ns.equals("minecraft") || usedBy(key(ns), mods)) continue;
				stale.put(dimensionsDir.resolve(ns).resolve(id.substring(colon + 1)).normalize(), id);
			}
		}
		List<Item> found = new ArrayList<>();
		JsonObject list = dimensionList(root);
		if (list != null && list.has("dimensions") && list.has("world") && list.has("time")
				&& root.resolve(list.get("world").getAsString()).normalize().equals(world)) { // Not a list from another world.
			Set<Path> loaded = new HashSet<>();
			for (JsonElement e : list.getAsJsonArray("dimensions")) {
				JsonObject d = e.getAsJsonObject();
				if (d.has("folder")) loaded.add(root.resolve(d.get("folder").getAsString()).normalize());
			}
			loaded.removeAll(stale.keySet());
			if (!loaded.isEmpty()) {
				String when = java.time.Instant.ofEpochMilli(list.get("time").getAsLong()).toString().substring(0, 10);
				unusedDimensions(dimensionsDir, loaded, when, stale, found);
			}
		}
		for (java.util.Map.Entry<Path, String> e : stale.entrySet()) {
			if (found.stream().anyMatch(i -> i.forget().contains(e.getValue()))) continue;
			found.add(withForget(item("dimension", e.getKey(), e.getValue() + ": kept in the world settings, but no mod or data pack defines it any more; "
					+ "goes from world_gen_settings.dat too (a copy of that file goes to the trash)"), List.of(e.getValue())));
		}
		out.addAll(found);
	}

	private static Item withForget(Item i, List<String> forget) {
		return new Item(i.kind(), i.path(), i.size(), i.time(), i.note(), forget);
	}

	private static Path settingsFile(Path world) {
		return world.resolve("data").resolve("minecraft").resolve("world_gen_settings.dat");
	}

	/** The dimension ids in world_gen_settings.dat (26.x; older worlds move theirs there from level.dat on the first start). */
	private static Set<String> storedDimensions(Path world) {
		Path file = settingsFile(world);
		if (!Files.isRegularFile(file)) return Set.of();
		try {
			java.util.Map<String, Nbt.Tag> dims = dimensionsTag(Nbt.read(file));
			return dims == null ? Set.of() : new java.util.LinkedHashSet<>(dims.keySet());
		} catch (IOException | RuntimeException e) {
			return Set.of();
		}
	}

	private static java.util.Map<String, Nbt.Tag> dimensionsTag(Nbt.Root root) {
		java.util.Map<String, Nbt.Tag> top = root.tag().compound();
		Nbt.Tag data = top == null ? null : top.get("data");
		java.util.Map<String, Nbt.Tag> d = data == null ? null : data.compound();
		Nbt.Tag dims = d == null ? null : d.get("dimensions");
		return dims == null ? null : dims.compound();
	}

	/** Takes dimension ids out of world_gen_settings.dat; a copy of the file as it was goes to the trash first. */
	public void forget(List<String> ids) throws IOException {
		Path file = settingsFile(files.root().resolve(files.worldFolder()));
		files.checkWritable(file);
		Nbt.Root root = Nbt.read(file);
		java.util.Map<String, Nbt.Tag> dims = dimensionsTag(root);
		if (dims == null || !ids.stream().anyMatch(dims::containsKey)) return;
		Path copy = file.resolveSibling("world_gen_settings.dat.before-cleanup-" + System.currentTimeMillis());
		Files.copy(file, copy);
		files.trash(copy);
		ids.forEach(dims::remove);
		Nbt.write(file, root);
	}

	/** Dimension ids that a mod (nested jars and built-in packs included) or a data pack of the world defines. */
	private static Set<String> definedDimensions(Path root, Path world) {
		Set<String> ids = new HashSet<>();
		try (Stream<Path> list = Files.list(root.resolve("mods"))) {
			for (Path jar : list.filter(f -> f.getFileName().toString().endsWith(".jar")).toList()) {
				try (ZipFile zip = new ZipFile(jar.toFile())) {
					for (ZipEntry e : java.util.Collections.list(zip.entries())) {
						dimensionEntry(e.getName(), ids);
						if (e.getName().endsWith(".jar")) nestedDimensions(zip.getInputStream(e), ids, 0);
					}
				} catch (IOException | RuntimeException e) {
					// Not a readable jar.
				}
			}
		} catch (IOException e) {
			// No mods folder.
		}
		try (Stream<Path> list = Files.list(world.resolve("datapacks"))) {
			for (Path pack : list.toList()) {
				String name = pack.getFileName().toString();
				if (Files.isDirectory(pack)) {
					try (Stream<Path> walk = Files.walk(pack, 12)) {
						walk.forEach(f -> dimensionEntry(pack.relativize(f).toString().replace('\\', '/'), ids));
					}
				} else if (name.endsWith(".zip") || name.endsWith(".jar")) {
					try (ZipFile zip = new ZipFile(pack.toFile())) {
						for (ZipEntry e : java.util.Collections.list(zip.entries())) dimensionEntry(e.getName(), ids);
					} catch (IOException | RuntimeException e) {
						// Not a readable zip.
					}
				}
			}
		} catch (IOException e) {
			// No data packs.
		}
		return ids;
	}

	private static void dimensionEntry(String name, Set<String> ids) {
		java.util.regex.Matcher m = DIMENSION_FILE.matcher(name);
		if (m.find()) ids.add(m.group(1) + ":" + m.group(2));
	}

	private static void nestedDimensions(InputStream in, Set<String> ids, int depth) throws IOException {
		if (depth > 3) return;
		try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(in.readAllBytes()))) {
			for (ZipEntry e; (e = zip.getNextEntry()) != null; ) {
				dimensionEntry(e.getName(), ids);
				if (e.getName().endsWith(".jar")) nestedDimensions(new ByteArrayInputStream(zip.readAllBytes()), ids, depth + 1);
			}
		}
	}

	/** The top-most folders under dimensions/ that hold no loaded dimension: a whole namespace when none of its loaded. */
	private void unusedDimensions(Path dir, Set<Path> loaded, String when, java.util.Map<Path, String> stale, List<Item> out) {
		try (Stream<Path> list = Files.list(dir)) {
			for (Path p : list.filter(Files::isDirectory).sorted().toList()) {
				Path n = p.normalize();
				if (loaded.contains(n)) continue;
				if (loaded.stream().anyMatch(l -> l.startsWith(n))) {
					unusedDimensions(n, loaded, when, stale, out);
					continue;
				}
				boolean namespace = dir.getFileName() != null && dir.getFileName().toString().equals("dimensions");
				String id = namespace ? p.getFileName() + " (all its dimensions)" : idOf(p);
				List<String> forget = stale.entrySet().stream().filter(e -> e.getKey().startsWith(n)).map(java.util.Map.Entry::getValue).toList();
				out.add(withForget(item("dimension", p, id + (forget.isEmpty() ? ": not loaded at the last start (" + when + ")"
						: ": kept in the world settings, but no mod or data pack defines it any more; goes from world_gen_settings.dat too")
						+ "; chunks, entities, POI, saved data and Distant Horizons LODs of it"), forget));
			}
		} catch (IOException e) {
			// No dimensions folder.
		}
	}

	/** world/dimensions/ns/a/b → ns:a/b. */
	private String idOf(Path p) {
		String rel = files.rel(p);
		int at = rel.indexOf("/dimensions/");
		String tail = at < 0 ? rel : rel.substring(at + "/dimensions/".length());
		int slash = tail.indexOf('/');
		return slash < 0 ? tail : tail.substring(0, slash) + ":" + tail.substring(slash + 1);
	}

	private Item item(String kind, Path p, String note) {
		long size = 0;
		long time = 0;
		try {
			time = Files.getLastModifiedTime(p).toMillis();
			size = Files.isDirectory(p) ? folderSize(p) : Files.size(p);
		} catch (IOException e) {
			// Shown without.
		}
		return new Item(kind, files.rel(p), size, time, note, List.of());
	}

	private static long folderSize(Path dir) throws IOException {
		try (Stream<Path> walk = Files.walk(dir)) {
			return walk.filter(Files::isRegularFile).mapToLong(f -> {
				try {
					return Files.size(f);
				} catch (IOException e) {
					return 0;
				}
			}).sum();
		}
	}
}
