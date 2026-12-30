package eu.explorerseden.nicecontrolcenter.panel;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.google.gson.reflect.TypeToken;
import eu.explorerseden.nicecontrolcenter.Json;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.function.Consumer;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import java.util.zip.ZipFile;

/**
 * Minecraft and Fabric versions: update Fabric Loader within the Minecraft version, or move to another
 * Minecraft version. Mods are checked on Modrinth (by file hash) for the target version first. Every
 * update makes a backup, swaps launcher and mods, starts the server, and restores the backup if the
 * server doesn't come up.
 */
public final class Versions {
	public record Installed(String mc, String loader, String installer, String jar) {
	}

	/** One mod in mods/ and what an update to the target version would do with it. */
	public static final class ModCheck {
		/** What the plan's actions are keyed by: the file name for mods, "datapacks/<file>" for data packs. */
		public String key;
		/** "mod" or "datapack" (data packs only when linked to GitHub in the mod's Updates). */
		public String kind = "mod";
		/** "github" when checked against a GitHub repository (update_github), else Modrinth or our own releases. */
		public String source;
		public String file;
		public String id;
		public String name;
		public String version;
		/** ok, update, missing (on Modrinth, nothing for the target), unknown (not on Modrinth), companion */
		public String status;
		public String newVersion;
		public String newFile;
		transient String url;
		transient String sha1;
		transient String newSha1;
		transient String sha256;
		transient String newSha256;
		/** The folder the file is in: mods/ or the world's datapacks/. */
		transient Path dir;
		/** Default action for the plan: keep, update or disable. */
		public String action;
		/** Fabric Loader this mod needs, from fabric.mod.json (e.g. ">=0.19.5"), when the target doesn't fit. */
		public String needsLoader;
		transient String loaderDep;
		/** The Minecraft version the offered file is tagged for on Modrinth when it isn't the target itself (26.4 for 26.4.1). */
		public String builtFor;
		/** The mod's "depends": {"minecraft": …} when the build for the version before doesn't allow the target. */
		public String needsMc;
		/** That "minecraft" dependency of the installed file, from fabric.mod.json. */
		transient List<String> mcDeps;
		/** When the newest build tagged for the target came out (Modrinth), if there is one. */
		transient java.time.Instant tagged;
	}

	public record HistoryEntry(long time, String from, String to, String by, String backup, String result) {
	}

	private static final Pattern LAUNCHER = Pattern.compile("fabric-server-mc\\.(.+)-loader\\.(.+)-launcher\\.(.+)\\.jar");
	private static final String META = "https://meta.fabricmc.net/v2/versions";
	private static final Pattern VERSION = Pattern.compile("[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}");
	private static final String MODRINTH = "https://api.modrinth.com/v2";

	private final Path serverDir;
	private final Supervisor server;
	private final Backups backups;
	private final Companion companion;
	private final Audit audit;
	private final Consumer<String> setServerJar;
	private final java.util.function.Supplier<String> serverJar;
	private final Path historyFile;
	private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(8)).followRedirects(HttpClient.Redirect.NORMAL).build();

	private volatile boolean running;
	private volatile String phase = "";
	private final List<String> log = new java.util.concurrent.CopyOnWriteArrayList<>();
	private volatile String result;
	/** Set while a downloaded update waits for the next restart; counted down by that start or a cancel. */
	private volatile java.util.concurrent.CountDownLatch waiting;
	private volatile boolean cancelled;
	private volatile boolean locked;
	private volatile String waitingFor;

	public Versions(Path serverDir, Supervisor server, Backups backups, Companion companion, Audit audit,
			java.util.function.Supplier<String> serverJar, Consumer<String> setServerJar, Path historyFile) {
		this.serverDir = serverDir;
		this.server = server;
		this.backups = backups;
		this.companion = companion;
		this.audit = audit;
		this.serverJar = serverJar;
		this.setServerJar = setServerJar;
		this.historyFile = historyFile;
	}

	// ── What's installed, what's available ─────────────────────────────────

	public Installed installed() {
		String jar = serverJar.get();
		Path launcher = serverDir.resolve(jar);
		String mc = null;
		String loader = null;
		if (Files.isRegularFile(launcher)) {
			try (ZipFile zip = new ZipFile(launcher.toFile())) {
				var entry = zip.getEntry("install.properties");
				if (entry != null) {
					Properties props = new Properties();
					try (InputStream in = zip.getInputStream(entry)) {
						props.load(in);
					}
					mc = props.getProperty("game-version");
					loader = props.getProperty("fabric-loader-version");
				}
			} catch (IOException e) {
				// Use the name.
			}
		}
		var m = LAUNCHER.matcher(jar);
		String installer = m.matches() ? m.group(3) : null;
		if (mc == null && m.matches()) mc = m.group(1);
		if (loader == null && m.matches()) loader = m.group(2);
		return new Installed(mc, loader, installer, jar);
	}

	public Map<String, Object> available(String mc) throws IOException, InterruptedException {
		Map<String, Object> out = new LinkedHashMap<>();
		List<Map<String, Object>> games = new ArrayList<>();
		for (JsonElement e : getJson(META + "/game").getAsJsonArray()) {
			JsonObject g = e.getAsJsonObject();
			games.add(Map.of("version", g.get("version").getAsString(), "stable", g.get("stable").getAsBoolean()));
		}
		out.put("games", games);
		if (mc != null) out.put("loaders", loaders(mc));
		return out;
	}

	private List<Map<String, Object>> loaders(String mc) throws IOException, InterruptedException {
		List<Map<String, Object>> out = new ArrayList<>();
		for (JsonElement e : getJson(META + "/loader/" + mc).getAsJsonArray()) {
			JsonObject l = e.getAsJsonObject().getAsJsonObject("loader");
			out.add(Map.of("version", l.get("version").getAsString(), "stable", l.get("stable").getAsBoolean()));
		}
		return out;
	}

	private String latestInstaller() throws IOException, InterruptedException {
		for (JsonElement e : getJson(META + "/installer").getAsJsonArray()) {
			if (e.getAsJsonObject().get("stable").getAsBoolean()) return e.getAsJsonObject().get("version").getAsString();
		}
		return getJson(META + "/installer").getAsJsonArray().get(0).getAsJsonObject().get("version").getAsString();
	}

	// ── Mod check ──────────────────────────────────────────────────────────

	/** Every mod in mods/ against the target Minecraft version. */
	public List<ModCheck> check(String targetMc) throws IOException, InterruptedException {
		return check(targetMc, null);
	}

	/** targetLoader (optional) also checks each mod's "depends": {"fabricloader": ">=x"}. */
	public List<ModCheck> check(String targetMc, String targetLoader) throws IOException, InterruptedException {
		String currentMc = installed().mc();
		boolean sameMc = targetMc.equals(currentMc);
		List<ModCheck> mods = new ArrayList<>();
		Path dir = serverDir.resolve("mods");
		if (!Files.isDirectory(dir)) return mods;
		try (Stream<Path> files = Files.list(dir)) {
			// Hashed in parallel: a big modpack has hundreds of jars.
			List<Path> jars = files.filter(f -> f.getFileName().toString().endsWith(".jar")).sorted().toList();
			List<ModCheck> checked;
			try {
				checked = jars.parallelStream().map(jar -> {
				ModCheck m = new ModCheck();
				m.file = jar.getFileName().toString();
				m.key = m.file;
				m.dir = dir;
				try {
					m.sha1 = sha1(jar);
				} catch (IOException e) {
					throw new java.io.UncheckedIOException(e);
				}
				readModJson(jar, m);
				return m;
				}).toList();
			} catch (java.io.UncheckedIOException e) {
				throw e.getCause();
			}
			mods.addAll(checked);
		}
		Map<String, ModCheck> byHash = new LinkedHashMap<>();
		for (ModCheck m : mods) byHash.put(m.sha1, m);
		JsonObject hashes = new JsonObject();
		JsonArray list = new JsonArray();
		byHash.keySet().forEach(list::add);
		hashes.add("hashes", list);
		hashes.addProperty("algorithm", "sha1");
		JsonObject current = byHash.isEmpty() ? new JsonObject() : postJson(MODRINTH + "/version_files", hashes).getAsJsonObject();
		JsonObject query = hashes.deepCopy();
		JsonArray loaders = new JsonArray();
		loaders.add("fabric");
		JsonArray games = new JsonArray();
		games.add(targetMc);
		query.add("loaders", loaders);
		query.add("game_versions", games);
		JsonObject updates = byHash.isEmpty() ? new JsonObject() : postJson(MODRINTH + "/version_files/update", query).getAsJsonObject();

		for (ModCheck m : mods) {
			if (m.file.startsWith("nice-control-center-")) {
				companionCheck(m, targetMc);
				loaderCheck(m, targetLoader);
				continue;
			}
			if (!current.has(m.sha1)) {
				m.status = "unknown";
				m.action = "keep";
				continue;
			}
			JsonObject now = current.getAsJsonObject(m.sha1);
			boolean nowSupports = contains(now.getAsJsonArray("game_versions"), targetMc);
			if (updates.has(m.sha1)) {
				JsonObject next = updates.getAsJsonObject(m.sha1);
				JsonObject file = primaryFile(next);
				if (file == null) {
					m.status = "unknown";
					m.action = "keep";
					continue;
				}
				boolean same = file.getAsJsonObject("hashes").get("sha1").getAsString().equalsIgnoreCase(m.sha1);
				m.tagged = published(next);
				// Never back to an older version: the installed one can be newer without being tagged for this hotfix.
				if (same || sameMc && !m.tagged.isAfter(published(now))) {
					m.status = "ok";
					m.action = "keep";
				} else {
					m.status = "update";
					m.action = "update";
					m.newVersion = next.get("version_number").getAsString();
					// A plain file name in mods/, whatever Modrinth sends.
					m.newFile = Path.of(file.get("filename").getAsString().replace('\\', '/')).getFileName().toString();
					if (!m.newFile.endsWith(".jar") || m.newFile.startsWith(".")) {
						m.status = "unknown";
						m.action = "keep";
						continue;
					}
					m.url = file.get("url").getAsString();
					m.newSha1 = file.getAsJsonObject("hashes").get("sha1").getAsString();
				}
			} else if (nowSupports) {
				m.status = "ok";
				m.action = "keep";
			} else {
				m.status = "missing";
				// Within the same Minecraft version nothing changes for the mod, so it stays.
				m.action = sameMc ? "keep" : "disable";
			}
		}
		minorFallback(mods, targetMc);
		// Not on Modrinth but linked to a GitHub repository in the mod's Updates (update_github): checked there, like the mod does.
		Map<String, String> github = githubLinks();
		for (ModCheck m : mods) {
			if ("unknown".equals(m.status) && m.id != null && github.containsKey(m.id)) githubCheck(m, github.get(m.id), targetMc, sameMc, ".jar");
		}
		mods.addAll(githubPacks(github, targetMc, sameMc));
		for (ModCheck m : mods) if (!m.file.startsWith("nice-control-center-")) loaderCheck(m, targetLoader);
		return mods;
	}

	/**
	 * Many mods tag their builds only with the minor version (26.4), which also runs on its hotfixes (26.4.1).
	 * For a hotfix target, the mods are looked up for the minor version too, and that build is offered when nothing
	 * is tagged for the target or it's clearly newer than what is, and its fabric.mod.json allows the target;
	 * otherwise needsMc says what it allows (when there's nothing else).
	 */
	private void minorFallback(List<ModCheck> mods, String targetMc) throws IOException, InterruptedException {
		String minor = minorOf(targetMc);
		if (minor == null) return;
		List<ModCheck> missing = mods.stream().filter(m -> ("missing".equals(m.status) || m.tagged != null) && "mod".equals(m.kind) && m.source == null).toList();
		if (missing.isEmpty()) return;
		JsonObject query = new JsonObject();
		JsonArray list = new JsonArray();
		missing.forEach(m -> list.add(m.sha1));
		query.add("hashes", list);
		query.addProperty("algorithm", "sha1");
		JsonArray loaders = new JsonArray();
		loaders.add("fabric");
		JsonArray games = new JsonArray();
		games.add(minor);
		query.add("loaders", loaders);
		query.add("game_versions", games);
		JsonObject updates = postJson(MODRINTH + "/version_files/update", query).getAsJsonObject();
		for (ModCheck m : missing) {
			if (!updates.has(m.sha1)) continue;
			JsonObject next = updates.getAsJsonObject(m.sha1);
			JsonObject file = primaryFile(next);
			if (file == null) continue;
			String sha1 = file.getAsJsonObject("hashes").get("sha1").getAsString();
			String fileName = Path.of(file.get("filename").getAsString().replace('\\', '/')).getFileName().toString();
			boolean same = sha1.equalsIgnoreCase(m.sha1);
			// Separate builds for each come out together: only one well after the tagged one is a newer version.
			if (m.tagged != null && published(next).isBefore(m.tagged.plus(NEWER_BUILD))) continue;
			if (!same && (!fileName.endsWith(".jar") || fileName.startsWith("."))) continue;
			List<String> deps;
			try {
				deps = same ? m.mcDeps : remoteMcDeps(file.get("url").getAsString(), sha1);
			} catch (IOException e) {
				// Can't tell; the mod stays as it was found.
				continue;
			}
			if (!McRange.allows(deps, targetMc)) {
				if (m.tagged == null) m.needsMc = String.join(" or ", deps);
				continue;
			}
			m.builtFor = minor;
			if (same) {
				m.status = "ok";
				m.action = "keep";
			} else {
				m.status = "update";
				m.action = "update";
				m.newVersion = next.get("version_number").getAsString();
				m.newFile = fileName;
				m.url = file.get("url").getAsString();
				m.newSha1 = sha1;
			}
		}
	}

	/** How much later a build for the minor version has to be than the one tagged for the hotfix to count as newer. */
	private static final Duration NEWER_BUILD = Duration.ofHours(6);

	/** When a Modrinth version came out (the start of time when it doesn't say). */
	private static java.time.Instant published(JsonObject version) {
		try {
			return java.time.Instant.parse(version.get("date_published").getAsString());
		} catch (RuntimeException e) {
			return java.time.Instant.EPOCH;
		}
	}

	/** "26.4.1" → "26.4"; null when the version has no third number (or isn't a plain release). */
	static String minorOf(String mc) {
		if (!mc.matches("\\d+\\.\\d+\\.\\d+")) return null;
		return mc.substring(0, mc.lastIndexOf('.'));
	}

	/** "depends" → "minecraft" of a fabric.mod.json: one string or a list; null when it has none. */
	private static List<String> mcDeps(JsonObject modJson) {
		if (!modJson.has("depends") || !modJson.get("depends").isJsonObject()) return null;
		JsonElement dep = modJson.getAsJsonObject("depends").get("minecraft");
		if (dep == null) return null;
		List<String> out = new ArrayList<>();
		if (dep.isJsonPrimitive()) out.add(dep.getAsString());
		else if (dep.isJsonArray()) for (JsonElement e : dep.getAsJsonArray()) if (e.isJsonPrimitive()) out.add(e.getAsString());
		return out.isEmpty() ? null : out;
	}

	/** Minecraft dependencies of files on Modrinth by SHA-1: the plan and the update run check the same files. */
	private final Map<String, List<String>> remoteDeps = new java.util.concurrent.ConcurrentHashMap<>();

	/** Downloads the jar (to memory) and reads its "minecraft" dependency; an empty list when there is none. */
	private List<String> remoteMcDeps(String url, String sha1) throws IOException, InterruptedException {
		List<String> cached = remoteDeps.get(sha1.toLowerCase(java.util.Locale.ROOT));
		if (cached != null) return cached;
		HttpResponse<byte[]> r = http.send(request(url).timeout(Duration.ofMinutes(2)).GET().build(), HttpResponse.BodyHandlers.ofByteArray());
		if (r.statusCode() != 200) throw new IOException("Download failed (" + r.statusCode() + "): " + url);
		List<String> deps = List.of();
		try (var zip = new java.util.zip.ZipInputStream(new java.io.ByteArrayInputStream(r.body()))) {
			for (var e = zip.getNextEntry(); e != null; e = zip.getNextEntry()) {
				if (!e.getName().equals("fabric.mod.json")) continue;
				List<String> found = mcDeps(JsonParser.parseString(new String(zip.readAllBytes(), StandardCharsets.UTF_8)).getAsJsonObject());
				if (found != null) deps = List.copyOf(found);
				break;
			}
		} catch (RuntimeException e) {
			throw new IOException("Couldn't read " + url, e);
		}
		remoteDeps.put(sha1.toLowerCase(java.util.Locale.ROOT), deps);
		return deps;
	}

	/** The mod's GitHub links (config/nicecontrolcenter.json → update_github): mod id or data pack name → "owner/repo". */
	private Map<String, String> githubLinks() {
		Map<String, String> out = new LinkedHashMap<>();
		Path config = serverDir.resolve("config").resolve("nicecontrolcenter.json");
		try {
			if (!Files.isRegularFile(config)) return out;
			JsonElement root = JsonParser.parseString(Files.readString(config));
			if (!root.isJsonObject() || !root.getAsJsonObject().has("update_github") || !root.getAsJsonObject().get("update_github").isJsonObject()) return out;
			for (Map.Entry<String, JsonElement> e : root.getAsJsonObject().getAsJsonObject("update_github").entrySet()) {
				String repo = e.getValue().isJsonPrimitive() ? e.getValue().getAsString().strip() : "";
				if (repo.matches("[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")) out.put(e.getKey(), repo);
			}
		} catch (IOException | RuntimeException e) {
			// No links readable: GitHub isn't checked.
		}
		return out;
	}

	/** Data packs (zips in the world's datapacks folder) that have a GitHub link. */
	private List<ModCheck> githubPacks(Map<String, String> github, String targetMc, boolean sameMc) {
		List<ModCheck> out = new ArrayList<>();
		if (github.isEmpty()) return out;
		String level = ServerTuning.readProperties(serverDir.resolve("server.properties")).getProperty("level-name", "world").strip();
		Path packs = serverDir.resolve(level.isEmpty() ? "world" : level).resolve("datapacks");
		if (!Files.isDirectory(packs)) return out;
		try (Stream<Path> files = Files.list(packs)) {
			for (Path zip : files.filter(f -> f.getFileName().toString().endsWith(".zip")).sorted().toList()) {
				String name = zip.getFileName().toString();
				String id = name.substring(0, name.length() - 4);
				if (!github.containsKey(id)) continue;
				ModCheck m = new ModCheck();
				m.kind = "datapack";
				m.file = name;
				m.key = "datapacks/" + name;
				m.dir = packs;
				m.id = id;
				m.name = id;
				m.sha1 = sha1(zip);
				githubCheck(m, github.get(id), targetMc, sameMc, ".zip");
				out.add(m);
			}
		} catch (IOException e) {
			// Data packs not readable: only mods are checked.
		}
		return out;
	}

	private static final Pattern MC_TAG = Pattern.compile("-mc([0-9][0-9.]*)$");
	private static final Pattern MC_NAME = Pattern.compile("mc[0-9]+\\.[0-9]");

	/**
	 * The newest release with a file for the target Minecraft version, picked the way the mod's Updates picks it: a tag
	 * ending in -mc26.4 serves 26.4 and 26.4.x, a file named after the version wins, a file named after another never fits.
	 * Without one, a mod is turned off on a Minecraft change and a data pack is kept (packs often still load).
	 */
	private void githubCheck(ModCheck m, String repo, String targetMc, boolean sameMc, String extension) {
		m.source = "github";
		m.status = "missing";
		m.action = sameMc || m.kind.equals("datapack") ? "keep" : "disable";
		try {
			JsonArray releases = getJson("https://api.github.com/repos/" + repo + "/releases?per_page=30").getAsJsonArray();
			// A repo with several variants (Katters Structures: full, only villages, …) as separate releases: the file
			// named like the installed one (versions left out) first; any fitting file only when none is.
			String stem = stem(m.file);
			JsonObject release = null;
			JsonObject asset = null;
			for (boolean sameName : new boolean[] {true, false}) {
				for (JsonElement el : releases) {
					JsonObject r = el.getAsJsonObject();
					if (r.get("draft").getAsBoolean() || r.get("prerelease").getAsBoolean()) continue;
					// Never an older version than the installed one: a jar built by hand matches no release
					// file, and an old release named like it (NiceMerl 1.8.3 → mod-v1.0.0, 2026-12-20) must not win.
					if (older(tagVersion(r.get("tag_name").getAsString()), m.version)) continue;
					JsonObject a = githubAsset(r, extension, targetMc, sameName ? stem : null);
					if (a != null) {
						release = r;
						asset = a;
						break;
					}
				}
				if (asset != null) break;
			}
			if (asset != null) {
				String file = Path.of(asset.get("name").getAsString().replace('\\', '/')).getFileName().toString();
				String digest = asset.has("digest") && asset.get("digest").isJsonPrimitive() ? asset.get("digest").getAsString() : "";
				if (m.sha256 == null && digest.startsWith("sha256:")) m.sha256 = sha256(m.dir.resolve(m.file));
				boolean same = digest.startsWith("sha256:") ? digest.substring(7).equalsIgnoreCase(m.sha256) : file.equals(m.file);
				if (same) {
					m.status = "ok";
					m.action = "keep";
				} else if (file.endsWith(extension) && !file.startsWith(".")) {
					m.status = "update";
					m.action = "update";
					m.newVersion = release.get("tag_name").getAsString();
					m.newFile = file;
					m.url = asset.get("browser_download_url").getAsString();
					m.newSha256 = digest.startsWith("sha256:") ? digest.substring(7) : null;
				}
			}
		} catch (IOException | InterruptedException | RuntimeException e) {
			if (e instanceof InterruptedException) Thread.currentThread().interrupt();
			m.status = "unknown";
			m.action = "keep";
		}
	}

	/**
	 * A file name without its numbers, Minecraft version and extension: "Katters.Structures.v2.9.jar" →
	 * "katters.structures.v.", and "nice-merl-1.9.2-mc26.4.jar" the same as "nice-merl-1.8.3.jar".
	 */
	static String stem(String file) {
		String name = file.toLowerCase(java.util.Locale.ROOT);
		int dot = name.lastIndexOf('.');
		if (dot > 0) name = name.substring(0, dot);
		name = name.replaceAll("[-_+.]?mc[0-9][0-9.]*", "");
		return name.replaceAll("[0-9]+", "");
	}

	private static final Pattern DOTTED = Pattern.compile("(\\d+(?:\\.\\d+)*)");

	/** The version in a release tag without its Minecraft part: "mod-v1.9.2-mc26.4" → "1.9.2"; "" when it has none. */
	static String tagVersion(String tag) {
		java.util.regex.Matcher m = DOTTED.matcher(MC_TAG.matcher(tag).replaceAll(""));
		return m.find() ? m.group(1) : "";
	}

	/** True only when both read as dotted numbers and latest is below installed; anything else is not older. */
	static boolean older(String latest, String installed) {
		java.util.regex.Matcher a = DOTTED.matcher(latest == null ? "" : latest);
		java.util.regex.Matcher b = DOTTED.matcher(installed == null ? "" : installed);
		if (!a.find() || !b.find()) return false;
		String[] x = a.group(1).split("\\.");
		String[] y = b.group(1).split("\\.");
		for (int i = 0; i < Math.max(x.length, y.length); i++) {
			long p = i < x.length ? Long.parseLong(x[i]) : 0;
			long q = i < y.length ? Long.parseLong(y[i]) : 0;
			if (p != q) return p < q;
		}
		return false;
	}

	/** stem: only a file named like the installed one (null: any). */
	private static JsonObject githubAsset(JsonObject release, String extension, String gameVersion, String stem) {
		java.util.regex.Matcher tagMc = MC_TAG.matcher(release.get("tag_name").getAsString());
		boolean tagFits = false;
		if (tagMc.find()) {
			String mc = tagMc.group(1);
			if (!gameVersion.equals(mc) && !gameVersion.startsWith(mc + ".")) return null;
			tagFits = true;
		}
		JsonObject fallback = null;
		for (JsonElement el : release.getAsJsonArray("assets")) {
			JsonObject candidate = el.getAsJsonObject();
			String name = candidate.get("name").getAsString();
			if (!name.endsWith(extension) || stem != null && !stem(name).equals(stem)) continue;
			if (name.contains(gameVersion)) return candidate;
			if (fallback == null && (tagFits || !MC_NAME.matcher(name).find())) fallback = candidate;
		}
		return fallback;
	}

	/** Only the common forms ">=x", ">x", "x" and "*" are understood; anything else isn't judged. */
	private static void loaderCheck(ModCheck m, String targetLoader) {
		if (targetLoader == null || m.loaderDep == null) return;
		for (String part : m.loaderDep.split("\\s+")) {
			String p = part.strip();
			boolean ok;
			if (p.isEmpty() || p.equals("*")) continue;
			if (p.startsWith(">=")) ok = Companion.compare(targetLoader, p.substring(2)) >= 0;
			else if (p.startsWith(">")) ok = Companion.compare(targetLoader, p.substring(1)) > 0;
			else if (Character.isDigit(p.charAt(0))) ok = Companion.compare(targetLoader, p) >= 0;
			else continue;
			if (!ok) {
				m.needsLoader = p;
				return;
			}
		}
	}

	private void companionCheck(ModCheck m, String targetMc) {
		m.status = "companion";
		m.action = "keep";
		try {
			Companion.Release r = companion.latest(targetMc);
			if (r == null) {
				m.status = "missing";
				m.action = "disable";
			} else {
				m.newVersion = r.version();
			}
		} catch (IOException | InterruptedException | RuntimeException e) {
			// Checked again before the next start.
		}
	}

	private static void readModJson(Path jar, ModCheck m) {
		m.name = jar.getFileName().toString();
		try (ZipFile zip = new ZipFile(jar.toFile())) {
			var entry = zip.getEntry("fabric.mod.json");
			if (entry == null) return;
			try (InputStream in = zip.getInputStream(entry)) {
				JsonObject json = JsonParser.parseString(new String(in.readAllBytes(), StandardCharsets.UTF_8)).getAsJsonObject();
				if (json.has("id")) m.id = json.get("id").getAsString();
				if (json.has("name")) m.name = json.get("name").getAsString();
				if (json.has("version")) m.version = json.get("version").getAsString();
				if (json.has("depends") && json.get("depends").isJsonObject()) {
					m.mcDeps = mcDeps(json);
					JsonElement dep = json.getAsJsonObject("depends").get("fabricloader");
					if (dep != null && dep.isJsonPrimitive()) m.loaderDep = dep.getAsString();
					else if (dep != null && dep.isJsonArray() && !dep.getAsJsonArray().isEmpty()) m.loaderDep = dep.getAsJsonArray().get(0).getAsString();
				}
			}
		} catch (IOException | RuntimeException e) {
			// File name only.
		}
	}

	// ── Updating ───────────────────────────────────────────────────────────

	public Map<String, Object> status() {
		Map<String, Object> out = new LinkedHashMap<>();
		out.put("running", running);
		out.put("phase", phase);
		out.put("log", log);
		out.put("result", result);
		out.put("waiting", waiting != null);
		out.put("waitingFor", waiting != null ? waitingFor : null);
		out.put("history", history());
		// The backup before the update (or before a rollback's restore): its progress under the steps.
		if (running && backups.busy()) out.put("backup", backups.status());
		return out;
	}

	/** Starts the update in the background. actions: file name → keep/update/disable. Returns an error or null. */
	public synchronized String start(String targetMc, String loader, Map<String, String> actions, String by, boolean backupFirst) {
		return start(targetMc, loader, actions, by, backupFirst, false);
	}

	/** atRestart: download now, swap the files on the next server start (scheduled restart, manual start or restart). */
	public synchronized String start(String targetMc, String loader, Map<String, String> actions, String by, boolean backupFirst, boolean atRestart) {
		if (running) return "An update is already running.";
		if (backups.busy()) return "A backup is running; try again in a moment.";
		if (targetMc == null || loader == null || targetMc.isBlank() || loader.isBlank()) return "Choose a Minecraft and a Fabric Loader version.";
		// Both end up in a download URL and in the launcher's file name.
		if (!VERSION.matcher(targetMc).matches() || !VERSION.matcher(loader).matches()) return "That doesn't look like a version number.";
		running = true;
		log.clear();
		result = null;
		Thread t = new Thread(() -> {
			try {
				result = run(targetMc, loader, actions == null ? Map.of() : actions, by, backupFirst, atRestart);
			} catch (InterruptedException e) {
				result = "Interrupted";
				Thread.currentThread().interrupt();
			} catch (IOException | RuntimeException e) {
				result = "Failed: " + e.getMessage();
				step(result);
			} finally {
				phase = "";
				waiting = null;
				server.takeOverNextStart(null);
				if (locked) server.unlock();
				locked = false;
				running = false;
			}
		}, "version-update");
		t.setDaemon(true);
		t.start();
		return null;
	}

	/**
	 * With backupFirst the whole server folder is backed up, and a failed start restores it (and Undo
	 * works later). Without, the files the update replaces (mods, server jar) are kept aside in
	 * .panel-tmp/update-old, and a failed start puts them back.
	 */
	/** Cancels an update that waits for the next restart. Returns an error or null. */
	public synchronized String cancelScheduled(String by) {
		java.util.concurrent.CountDownLatch w = waiting;
		if (w == null) return "No update is waiting for a restart.";
		cancelled = true;
		server.takeOverNextStart(null);
		w.countDown();
		audit.log(by, "versions.cancel", waitingFor, null);
		return null;
	}

	private String run(String targetMc, String loader, Map<String, String> actions, String by, boolean backupFirst, boolean atRestart) throws IOException, InterruptedException {
		Installed before = installed();
		String from = "Minecraft " + before.mc() + ", Fabric Loader " + before.loader();
		String to = "Minecraft " + targetMc + ", Fabric Loader " + loader;
		step("Updating from " + from + " to " + to);
		audit.log(by, "versions.update", from + " → " + to, null);

		phase = "Checking mods";
		List<ModCheck> mods = check(targetMc, loader);
		for (ModCheck m : mods) {
			String chosen = actions.get(m.key);
			if (chosen != null && List.of("keep", "update", "disable").contains(chosen)) m.action = chosen;
			if (m.action.equals("update") && m.url == null) m.action = "keep";
		}

		String backup = null;
		String error;
		if (backupFirst && !atRestart) {
			backup = backup(targetMc, loader, by);
			if (backup == null) return finish(from, to, by, null, "Stopped: the backup failed (" + backups.lastError() + "), nothing was changed.");
		}
		Path aside = serverDir.resolve(ServerFiles.TMP).resolve("update-old");
		if (!backupFirst) {
			ServerFiles.deleteRecursively(aside);
			Files.createDirectories(aside.resolve("mods"));
			Files.createDirectories(aside.resolve("datapacks"));
		}

		phase = "Downloading";
		String installer = latestInstaller();
		String jarName = "fabric-server-mc." + targetMc + "-loader." + loader + "-launcher." + installer + ".jar";
		Path tmpDir = serverDir.resolve(ServerFiles.TMP).resolve("update");
		Files.createDirectories(tmpDir);
		Path launcherTmp = tmpDir.resolve(jarName);
		download(META + "/loader/" + targetMc + "/" + loader + "/" + installer + "/server/jar", launcherTmp, null);
		step("Downloaded " + jarName);
		Map<ModCheck, Path> downloaded = new LinkedHashMap<>();
		for (ModCheck m : mods) {
			if (!m.action.equals("update")) continue;
			Path target = tmpDir.resolve(m.newFile);
			download(m.url, target, m.newSha1, m.newSha256);
			downloaded.put(m, target);
			step("Downloaded " + m.name + " " + m.newVersion);
		}

		if (atRestart) {
			cancelled = false;
			waitingFor = to;
			java.util.concurrent.CountDownLatch latch = new java.util.concurrent.CountDownLatch(1);
			waiting = latch;
			server.takeOverNextStart(() -> {
				latch.countDown();
				return true;
			});
			phase = "Waiting for the next restart";
			step("Everything is downloaded. The update is applied the next time the server starts (scheduled restart, Restart or Start)");
			latch.await();
			waiting = null;
			if (cancelled) {
				ServerFiles.deleteRecursively(tmpDir);
				return finish(from, to, by, null, "Cancelled: the scheduled update was called off, nothing was changed.");
			}
			// The start that released the latch did nothing; keep others from starting while files move.
			server.lock("The scheduled update is being applied.");
			locked = true;
			server.awaitState(10 * 60_000L, Supervisor.State.STOPPED, Supervisor.State.CRASHED);
			if (backupFirst) {
				backup = backup(targetMc, loader, by);
				if (backup == null) {
					server.unlock();
					locked = false;
					server.start();
					return finish(from, to, by, null, "Stopped: the backup failed (" + backups.lastError() + "), nothing was changed; the server starts on the old version.");
				}
			}
		}

		phase = "Stopping the server";
		if (server.running()) {
			step("Stopping the server");
			server.stop();
			if (!server.awaitState(10 * 60_000L, Supervisor.State.STOPPED, Supervisor.State.CRASHED)) {
				return finish(from, to, by, backup, "Stopped: the server didn't stop within 10 minutes; nothing was changed.");
			}
		}
		server.stop();

		phase = "Swapping files";
		Path modsDir = serverDir.resolve("mods");
		for (Map.Entry<ModCheck, Path> d : downloaded.entrySet()) {
			ModCheck m = d.getKey();
			Path old = m.dir.resolve(m.file);
			if (!backupFirst && Files.exists(old)) Files.move(old, aside.resolve(asideDir(m)).resolve(m.file), StandardCopyOption.REPLACE_EXISTING);
			else Files.deleteIfExists(old);
			Files.move(d.getValue(), m.dir.resolve(m.newFile), StandardCopyOption.REPLACE_EXISTING);
			step("Updated " + m.name + " → " + m.newVersion);
		}
		// Fabric only loads *.jar and Minecraft only *.zip packs, so a .disabled ending turns them off; renaming it back turns them on.
		for (ModCheck m : mods) {
			if (!m.action.equals("disable") || !Files.exists(m.dir.resolve(m.file))) continue;
			Files.move(m.dir.resolve(m.file), m.dir.resolve(m.file + ".disabled"), StandardCopyOption.REPLACE_EXISTING);
			step("Turned off " + m.name + " (" + m.file + ".disabled)");
		}
		Files.move(launcherTmp, serverDir.resolve(jarName), StandardCopyOption.REPLACE_EXISTING);
		String oldJar = before.jar();
		setServerJar.accept(jarName);
		if (!oldJar.equals(jarName) && Files.exists(serverDir.resolve(oldJar))) {
			if (!backupFirst) Files.move(serverDir.resolve(oldJar), aside.resolve(oldJar), StandardCopyOption.REPLACE_EXISTING);
			else Files.deleteIfExists(serverDir.resolve(oldJar));
		}
		step("Server jar is now " + jarName);

		if (locked) server.unlock();
		locked = false;
		phase = "Starting";
		step("Starting the server (the first start of a new version downloads and prepares Minecraft, which can take a few minutes)");
		error = server.start();
		boolean up = error == null && server.awaitState(15 * 60_000L, Supervisor.State.RUNNING, Supervisor.State.CRASHED, Supervisor.State.STOPPED)
				&& server.state() == Supervisor.State.RUNNING;
		if (up) {
			step("The server is running on the new version");
			return finish(from, to, by, backup, "Done");
		}

		phase = "Rolling back";
		server.stop();
		server.awaitState(5 * 60_000L, Supervisor.State.STOPPED, Supervisor.State.CRASHED);
		server.stop();
		if (!backupFirst) {
			step("The server didn't start" + (error == null ? "" : " (" + error + ")") + ". Putting the old files back");
			for (Map.Entry<ModCheck, Path> d : downloaded.entrySet()) Files.deleteIfExists(d.getKey().dir.resolve(d.getKey().newFile));
			try (var kept = Files.list(aside.resolve("mods"))) {
				for (Path f : kept.toList()) Files.move(f, modsDir.resolve(f.getFileName().toString()), StandardCopyOption.REPLACE_EXISTING);
			}
			for (Map.Entry<ModCheck, Path> d : downloaded.entrySet()) {
				ModCheck m = d.getKey();
				Path kept = aside.resolve("datapacks").resolve(m.file);
				if (m.kind.equals("datapack") && Files.exists(kept)) Files.move(kept, m.dir.resolve(m.file), StandardCopyOption.REPLACE_EXISTING);
			}
			for (ModCheck m : mods) {
				Path off = m.dir.resolve(m.file + ".disabled");
				if (m.action.equals("disable") && Files.exists(off)) Files.move(off, m.dir.resolve(m.file), StandardCopyOption.REPLACE_EXISTING);
			}
			if (Files.exists(aside.resolve(oldJar))) Files.move(aside.resolve(oldJar), serverDir.resolve(oldJar), StandardCopyOption.REPLACE_EXISTING);
			setServerJar.accept(oldJar);
			step("Old files back; starting the old version again");
			server.start();
			return finish(from, to, by, null, "Rolled back: the new version didn't start, so the old mods and server jar are back. The console shows why. "
					+ "If the new version already converted the world, restore a backup.");
		}
		step("The server didn't start" + (error == null ? "" : " (" + error + ")") + ". Restoring the backup " + backup);
		String restoreError = backups.restore(backup, List.of(), by);
		if (restoreError != null) return finish(from, to, by, backup, "The update failed and the restore failed too: " + restoreError);
		setServerJar.accept(oldJar);
		step("Restored; starting the old version again");
		server.start();
		return finish(from, to, by, backup, "Rolled back: the new version didn't start, so the backup was restored. The console shows why.");
	}

	/** Backs the server up and protects it for the update. Returns its name or null when it failed. */
	private String backup(String targetMc, String loader, String by) {
		phase = "Backing up";
		step("Making a backup first");
		if (backups.create("before update to " + targetMc + " " + loader, by) != null) return null;
		String backup = backups.lastCreated();
		backups.protect(backup);
		step("Backup " + backup);
		return backup;
	}

	private String finish(String from, String to, String by, String backup, String outcome) {
		step(outcome);
		backups.unprotect(backup);
		List<HistoryEntry> h = new ArrayList<>(history());
		h.addFirst(new HistoryEntry(System.currentTimeMillis(), from, to, by, backup, outcome));
		while (h.size() > 30) h.removeLast();
		try {
			Files.createDirectories(historyFile.getParent());
			AtomicFiles.writeString(historyFile, Json.GSON.toJson(h), StandardCharsets.UTF_8);
		} catch (IOException e) {
			// History only.
		}
		audit.log(by, "versions.result", to + ": " + outcome, null);
		return outcome;
	}

	/** Undo an update: stop, restore the backup made before it, switch back to its launcher, start. */
	public synchronized String undo(String backup, String by) {
		if (running) return "An update is already running.";
		if (!backups.exists(backup)) return "That backup doesn't exist anymore.";
		running = true;
		log.clear();
		result = null;
		Thread t = new Thread(() -> {
			try {
				phase = "Undoing";
				audit.log(by, "versions.undo", backup, null);
				step("Undoing the update with backup " + backup);
				String jar = null;
				for (Map<String, Object> c : backups.contents(backup)) {
					String p = (String) c.get("path");
					if (LAUNCHER.matcher(p).matches()) jar = p;
				}
				if (server.running()) {
					server.stop();
					server.awaitState(10 * 60_000L, Supervisor.State.STOPPED, Supervisor.State.CRASHED);
				}
				server.stop();
				String error = backups.restore(backup, List.of(), by);
				if (error != null) {
					result = "Undo failed: " + error;
					step(result);
					return;
				}
				if (jar != null) setServerJar.accept(jar);
				step("Restored" + (jar == null ? "" : "; server jar is " + jar) + ". Starting the server");
				server.start();
				result = "Undone";
				step(result);
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
			} catch (IOException | RuntimeException e) {
				result = "Undo failed: " + e.getMessage();
				step(result);
			} finally {
				phase = "";
				running = false;
			}
		}, "version-undo");
		t.setDaemon(true);
		t.start();
		return null;
	}

	public List<HistoryEntry> history() {
		try {
			if (Files.exists(historyFile)) {
				List<HistoryEntry> h = Json.GSON.fromJson(Files.readString(historyFile), new TypeToken<List<HistoryEntry>>() { }.getType());
				if (h != null) return h;
			}
		} catch (IOException | RuntimeException e) {
			// Empty.
		}
		return List.of();
	}

	private void step(String text) {
		log.add(text);
		server.note("Update: " + text);
	}

	// ── HTTP ───────────────────────────────────────────────────────────────

	private HttpRequest.Builder request(String url) {
		return HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(30))
				.header("User-Agent", "Explorers-Eden/nice-control-center-panel/" + Panel.VERSION + " (github.com/Explorers-Eden/Nice-Control-Center)");
	}

	private JsonElement getJson(String url) throws IOException, InterruptedException {
		HttpResponse<String> r = http.send(request(url).GET().build(), HttpResponse.BodyHandlers.ofString());
		if (r.statusCode() != 200) throw new IOException(url + " answered " + r.statusCode());
		return JsonParser.parseString(r.body());
	}

	private JsonElement postJson(String url, JsonObject body) throws IOException, InterruptedException {
		HttpResponse<String> r = http.send(request(url).header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString(body.toString())).build(),
				HttpResponse.BodyHandlers.ofString());
		if (r.statusCode() != 200) throw new IOException("Modrinth answered " + r.statusCode());
		return JsonParser.parseString(r.body());
	}

	private void download(String url, Path target, String expectedSha1) throws IOException, InterruptedException {
		download(url, target, expectedSha1, null);
	}

	/** Checked against the SHA-1 (Modrinth) or the SHA-256 (GitHub's digest), whichever is given. */
	private void download(String url, Path target, String expectedSha1, String expectedSha256) throws IOException, InterruptedException {
		HttpResponse<InputStream> r = http.send(request(url).timeout(Duration.ofMinutes(5)).GET().build(), HttpResponse.BodyHandlers.ofInputStream());
		if (r.statusCode() != 200) throw new IOException("Download failed (" + r.statusCode() + "): " + url);
		try (InputStream in = r.body()) {
			Files.copy(in, target, StandardCopyOption.REPLACE_EXISTING);
		}
		if (expectedSha1 != null && !sha1(target).equalsIgnoreCase(expectedSha1)
				|| expectedSha256 != null && !sha256(target).equalsIgnoreCase(expectedSha256)) {
			Files.deleteIfExists(target);
			throw new IOException("The download of " + target.getFileName() + " was damaged (checksum mismatch).");
		}
	}

	private static JsonObject primaryFile(JsonObject version) {
		JsonArray files = version.getAsJsonArray("files");
		JsonObject first = null;
		for (JsonElement f : files) {
			if (first == null) first = f.getAsJsonObject();
			if (f.getAsJsonObject().get("primary").getAsBoolean()) return f.getAsJsonObject();
		}
		return first;
	}

	private static boolean contains(JsonArray array, String value) {
		for (JsonElement e : array) if (e.getAsString().equals(value)) return true;
		return false;
	}

	private static String asideDir(ModCheck m) {
		return m.kind.equals("datapack") ? "datapacks" : "mods";
	}

	static String sha256(Path file) throws IOException {
		try (InputStream in = Files.newInputStream(file)) {
			MessageDigest md = MessageDigest.getInstance("SHA-256");
			byte[] buffer = new byte[65536];
			int n;
			while ((n = in.read(buffer)) > 0) md.update(buffer, 0, n);
			return java.util.HexFormat.of().formatHex(md.digest());
		} catch (java.security.NoSuchAlgorithmException e) {
			throw new IOException(e);
		}
	}

	static String sha1(Path file) throws IOException {
		try (InputStream in = Files.newInputStream(file)) {
			MessageDigest md = MessageDigest.getInstance("SHA-1");
			byte[] buf = new byte[1 << 16];
			int n;
			while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
			return HexFormat.of().formatHex(md.digest());
		} catch (java.security.NoSuchAlgorithmException e) {
			throw new IllegalStateException(e);
		}
	}
}
