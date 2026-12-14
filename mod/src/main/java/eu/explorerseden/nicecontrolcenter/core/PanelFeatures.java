package eu.explorerseden.nicecontrolcenter.core;

import eu.explorerseden.nicecontrolcenter.web.PanelMode;

/**
 * The community extras only come with the panel: market and inbox, games (with their dimensions), rewards and points,
 * NPCs and pets. On a server without the panel (the plain mod) their commands, the game dimensions and their parts of
 * the dashboard are left out; land claims, waypoint hubs and Discord stay.
 */
public final class PanelFeatures {
	private PanelFeatures() {
	}

	public static boolean on() {
		return PanelMode.active();
	}
}
