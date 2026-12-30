import { NextResponse } from "next/server";
import { requireApiRole } from "@/lib/route-auth";
import { fetchAssignedSites, fetchMonthlyTrends, fetchVisitSummary, fetchNotifications, fetchProfileByEmail, fetchVisits, mapNotification } from "@/lib/server/live-data";

export async function GET(request: Request) {
  try {
    const session = await requireApiRole("site_manager");
    const profile = await fetchProfileByEmail(session.email);
    const assignedSites = profile ? await fetchAssignedSites(profile) : [];
    const siteFilter = new URL(request.url).searchParams.get("site")?.trim();
    const allowedSiteNames = assignedSites.map((site) => site.name);
    if (!allowedSiteNames.length) return NextResponse.json({ message: "No sites are assigned to this site manager." }, { status: 403 });
    if (siteFilter && !allowedSiteNames.includes(siteFilter)) return NextResponse.json({ message: "Unauthorized site." }, { status: 403 });
    const sites = siteFilter ? [siteFilter] : allowedSiteNames;
    const [visits, notifications, trends, summary] = await Promise.all([
      fetchVisits({ sites, limit: 5 }),
      fetchNotifications(),
      fetchMonthlyTrends(sites),
      fetchVisitSummary(sites)
    ]);

    return NextResponse.json({
      trends,
      summary: {
        todaysVisitors: summary.visitorsToday,
        checkedInVisitors: summary.checkedIn,
        checkedOutVisitors: summary.checkedOut,
        totalVisitors: summary.totalVisitors
      },
      sites: assignedSites.map(({ id, name }) => ({ id, name })),
      selectedSite: siteFilter ?? "all",
      visits,
      notifications: notifications
        .map((item) => mapNotification(item))
        .filter((item) => item.userId === profile?.id)
        .slice(0, 10)
    });
  } catch {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }
}
