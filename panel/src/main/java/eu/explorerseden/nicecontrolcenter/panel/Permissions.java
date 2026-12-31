package eu.explorerseden.nicecontrolcenter.panel;

import java.util.List;
import java.util.Set;

/** Everything a role can allow. "*" allows all, including permissions added later. */
public final class Permissions {
	public record Permission(String id, String group, String label) {
	}

	public static final String ALL = "*";
	public static final String SERVER_VIEW = "server.view";
	public static final String SERVER_POWER = "server.power";
	public static final String CONSOLE_READ = "console.read";
	public static final String CONSOLE_WRITE = "console.write";
	public static final String SETTINGS_JAVA = "settings.java";
	public static final String DASHBOARD_VIEW = "dashboard.view";
	public static final String PLAYERS_MANAGE = "players.manage";
	public static final String SETTINGS_SERVER = "settings.server";
	public static final String UPDATES_MANAGE = "updates.manage";
	public static final String SCHEDULE_MANAGE = "schedule.manage";
	public static final String BACKUP_VIEW = "backup.view";
	public static final String BACKUP_CREATE = "backup.create";
	public static final String BACKUP_MANAGE = "backup.manage";
	public static final String FILES_READ = "files.read";
	public static final String FILES_WRITE = "files.write";
	public static final String FILES_CONFIG = "files.config";
	public static final String FILES_SFTP = "files.sftp";
	public static final String VERSIONS_MANAGE = "versions.manage";
	public static final String DISCORD_MANAGE = "discord.manage";
	public static final String MAP_MANAGE = "map.manage";
	public static final String WORLD_TRIM = "world.trim";
	public static final String CLAIMS_VIEW = "claims.view";
	public static final String CLAIMS_MANAGE = "claims.manage";
	public static final String USERS_ADMIN = "users.admin";
	public static final String AUDIT_VIEW = "audit.view";
	public static final String SUPPORT_VIEW = "support.view";
	public static final String SUPPORT_REPLY = "support.reply";
	public static final String SUPPORT_MANAGE = "support.manage";
	public static final String MOD_VIEW = "mod.view";
	public static final String MOD_ACT = "mod.act";
	public static final String MOD_MANAGE = "mod.manage";

	public static final List<Permission> CATALOG = List.of(
			new Permission(SERVER_VIEW, "Server", "See the server state"),
			new Permission(SERVER_POWER, "Server", "Start, stop, restart and kill the server"),
			new Permission(CONSOLE_READ, "Console", "Read the console"),
			new Permission(CONSOLE_WRITE, "Console", "Run console commands"),
			new Permission(DASHBOARD_VIEW, "Dashboard", "See the dashboard: performance, world, players, errors, reports"),
			new Permission(PLAYERS_MANAGE, "Dashboard", "Message, kick and ban players; extend and revoke their rewards; edit the whitelist, operators and bans"),
			new Permission(SETTINGS_SERVER, "Settings", "Change server.properties, game rules and data pack settings"),
			new Permission(SETTINGS_JAVA, "Settings", "Change startup and Java settings"),
			new Permission(UPDATES_MANAGE, "Settings", "Install and roll back mod and data pack updates"),
			new Permission(SCHEDULE_MANAGE, "Settings", "Edit and run scheduled tasks and commands"),
			new Permission(BACKUP_VIEW, "Backups", "See and download backups"),
			new Permission(BACKUP_CREATE, "Backups", "Make a backup"),
			new Permission(BACKUP_MANAGE, "Backups", "Restore, delete and pin backups, change backup settings"),
			new Permission(FILES_READ, "Files", "Browse and download all server files"),
			new Permission(FILES_WRITE, "Files", "Upload, edit, rename and delete server files, clean up logs"),
			new Permission(FILES_CONFIG, "Files", "Edit mod configs (only the config folder)"),
			new Permission(FILES_SFTP, "Files", "Log in with SFTP (read-only without \"Upload, edit…\")"),
			new Permission(VERSIONS_MANAGE, "Server", "Update Fabric and Minecraft, undo updates"),
			new Permission(DISCORD_MANAGE, "Settings", "Set up the Discord bridge and manage linked accounts"),
			new Permission(MAP_MANAGE, "Settings", "Set up the web map"),
			new Permission(WORLD_TRIM, "Server", "Trim and pregenerate the world"),
			new Permission(CLAIMS_VIEW, "Claims", "See land claims and players' claim blocks"),
			new Permission(CLAIMS_MANAGE, "Claims", "Change claims, claim blocks and the claim settings; import GOML claims"),
			new Permission(USERS_ADMIN, "Accounts", "Manage users and roles"),
			new Permission(AUDIT_VIEW, "Accounts", "Read the audit log"),
			new Permission(SUPPORT_VIEW, "Support", "Read Discord tickets and the ticket archive, search it, download transcripts"),
			new Permission(SUPPORT_REPLY, "Support", "Answer tickets from the panel; claim, close and reopen them"),
			new Permission(SUPPORT_MANAGE, "Support", "Set up tickets: categories, questions, the ticket message, tags, the import from discord-tickets"),
			new Permission(MOD_VIEW, "Moderation", "See Discord moderation cases, members and the server log"),
			new Permission(MOD_ACT, "Moderation", "Warn, time out, kick, ban and unban Discord members from the panel"),
			new Permission(MOD_MANAGE, "Moderation", "Set up auto-moderation, honeypot channels, log channels and messages"));

	private Permissions() {
	}

	public static boolean has(Set<String> granted, String permission) {
		return granted.contains(ALL) || granted.contains(permission);
	}

	public static boolean known(String permission) {
		return ALL.equals(permission) || CATALOG.stream().anyMatch(p -> p.id().equals(permission));
	}
}
