package com.scitedragames.drophavoc;

import java.net.URL;

// Sideload updates may come only from the project's own site and GitHub releases.
public final class UpdateSource {
    private UpdateSource() {}

    // where an update may start
    public static boolean allowed(String url) {
        try {
            URL u = new URL(url);
            if (!clean(u)) return false;
            String h = u.getHost().toLowerCase(java.util.Locale.ROOT), p = u.getPath();
            if (p.contains("..") || p.contains("%") || p.contains("\\")) return false;
            if (h.equals("kobifrah1991-svg.github.io")) return p.startsWith("/Drop-Havoc/");
            if (h.equals("github.com")) return p.startsWith("/kobifrah1991-svg/Drop-Havoc/releases/");
            return false;
        } catch (Exception e) { return false; }
    }

    // where GitHub itself may redirect a release download
    public static boolean allowedRedirect(String url) {
        if (allowed(url)) return true;
        try {
            URL u = new URL(url);
            String h = u.getHost().toLowerCase(java.util.Locale.ROOT);
            return clean(u) && (h.equals("objects.githubusercontent.com") || h.equals("release-assets.githubusercontent.com"));
        } catch (Exception e) { return false; }
    }

    private static boolean clean(URL u) { return "https".equals(u.getProtocol()) && u.getUserInfo() == null && (u.getPort() == -1 || u.getPort() == 443); }
}
