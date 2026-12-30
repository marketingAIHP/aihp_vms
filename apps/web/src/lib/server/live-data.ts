import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { formatIndiaDate, indiaDayBounds, indiaToday } from "@/lib/format";
import type { AppRole, ReportSummary, SettingsRecord, SiteManagerRecord, SiteRecord, VisitRecord } from "@/lib/types";
import {
  extractLegacyPhotoUrl,
  extractCompanyToVisit,
  extractModeOfCommute,
  extractVehicleNumber,
  extractPhotoStoragePath,
  getVisibleVisitNotes
} from "@/lib/server/visit-note-metadata";

type RawRole = "admin" | "host" | "receptionist" | "site_manager";
type RawVisitStatus =
  | "INVITED"
  | "QR_SHARED"
  | "ARRIVED"
  | "VERIFIED"
  | "CHECKED_IN"
  | "ACCESS_GRANTED"
  | "CANCELLED"
  | "DENIED"
  | "EXITED"
  | "CHECKED_OUT";

type ProfileRow = {
  company_name: string | null;
  email: string | null;
  employee_id?: string | null;
  full_name: string;
  id: string;
  is_active: boolean | null;
  phone_number: string | null;
  role: RawRole;
};

type VisitRow = {
  building: string;
  category: string | null;
  checked_in_at: string | null;
  checkout_method?: "MANUAL" | "AUTO" | null;
  company: string;
  company_to_visit?: string | null;
  created_at?: string | null;
  email: string | null;
  exited_at: string | null;
  floor: string;
  host_name: string;
  host_user_id: string;
  id: string;
  mobile: string | null;
  mode_of_commute?: string | null;
  notes: string | null;
  purpose: string;
  room: string;
  scheduled_at: string;
  status: RawVisitStatus;
  visitor_name: string;
  vehicle_number?: string | null;
};

type NotificationRow = {
  created_at: string;
  id: string;
  is_read: boolean | null;
  message: string;
  target_roles: RawRole[] | null;
  title: string;
  user_id: string | null;
};

type AuditRow = {
  action: string;
  actor_name: string | null;
  actor_role: RawRole | null;
  created_at: string;
  detail: string | null;
  id: string;
  target_id: string | null;
  target_table: string;
};

type MasterDataRow = {
  address?: string | null;
  id?: string;
  image_path?: string | null;
  is_active?: boolean | null;
  kind: string;
  sort_order: number | null;
  value: string;
};

const DEFAULT_SETTINGS: SettingsRecord = {
  companyName: "AIHP Visitor Management System",
  companyAddress: "",
  supportEmail: "support@aihpvms.local",
  notificationChannels: ["email", "sms", "whatsapp"],
  visitorPolicy:
    "Walk-in visitors must register using the check-in QR. Check-in and check-out are tracked against site access rules.",
  securityMode: "strict"
};

function quotePostgrestValue(value: string) {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

let supabaseAdminClient: SupabaseClient<any> | null | undefined;

export function getSupabaseAdminClient() {
  if (supabaseAdminClient !== undefined) {
    return supabaseAdminClient;
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    supabaseAdminClient = null;
    return null;
  }

  supabaseAdminClient = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false }
  });
  return supabaseAdminClient;
}

export function normalizeRole(role: RawRole | null | undefined): AppRole {
  return role === "admin" ? "admin" : "site_manager";
}

export function normalizeVisitStatus(row: Pick<VisitRow, "checked_in_at" | "exited_at" | "status">): VisitRecord["status"] | null {
  if (row.status === "CANCELLED" || row.status === "DENIED") {
    return null;
  }
  if (row.exited_at || row.status === "EXITED" || row.status === "CHECKED_OUT") {
    return "CHECKED_OUT";
  }
  return "CHECKED_IN";
}

async function resolveVisitPhotoUrl(notes: string | null) {
  const storagePath = extractPhotoStoragePath(notes);
  if (storagePath) {
    const supabase = getSupabaseAdminClient();
    if (!supabase) {
      return undefined;
    }

    const { data, error } = await supabase.storage.from("visitor-photos").createSignedUrl(storagePath, 60 * 10);
    if (!error && data?.signedUrl) {
      return data.signedUrl;
    }
  }

  const legacyPublicUrl = extractLegacyPhotoUrl(notes);
  return legacyPublicUrl || undefined;
}

export async function mapVisitRecord(row: VisitRow, includePhoto = false): Promise<VisitRecord | null> {
  const status = normalizeVisitStatus(row);
  if (!status) {
    return null;
  }

  const photoUrl = includePhoto ? await resolveVisitPhotoUrl(row.notes) : undefined;

  return {
    id: row.id,
    visitorName: row.visitor_name,
    mobileNumber: row.mobile ?? "",
    email: row.email ?? "",
    companyName: row.company,
    companyToVisit: row.company_to_visit || extractCompanyToVisit(row.notes) || row.building || "",
    purposeOfVisit: row.purpose,
    category: row.category ?? undefined,
    personToMeet: row.host_name,
    remarks: getVisibleVisitNotes(row.notes),
    siteId: row.building,
    siteName: row.building,
    siteManagerId: row.host_user_id,
    siteManagerName: row.host_name,
    floor: row.floor ?? undefined,
    room: row.room ?? undefined,
    modeOfCommute: row.mode_of_commute || extractModeOfCommute(row.notes) || undefined,
    vehicleNumber: row.vehicle_number || extractVehicleNumber(row.notes) || undefined,
    photoUrl,
    status,
    checkInAt: row.checked_in_at ?? row.scheduled_at,
    checkOutAt: row.exited_at ?? undefined,
    checkoutMethod: row.checkout_method ?? undefined
  };
}

export function mapSiteManagerRecord(row: ProfileRow, assignedSites?: SiteRecord[]): SiteManagerRecord {
  const sites = assignedSites?.length
    ? assignedSites
    : row.company_name
      ? [{ id: row.company_name, name: row.company_name, address: "", isActive: true }]
      : [];
  return {
    id: row.id,
    name: row.full_name,
    email: row.email ?? "",
    phone: row.phone_number ?? "",
    siteId: sites[0]?.id ?? "",
    siteName: sites[0]?.name ?? "",
    siteIds: sites.map((site) => site.id),
    siteNames: sites.map((site) => site.name),
    isActive: row.is_active !== false
  };
}

/** Returns the sites a manager may access. The profile value is a safe legacy fallback. */
export async function fetchAssignedSites(profile: Pick<ProfileRow, "id" | "company_name">): Promise<SiteRecord[]> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) throw new Error("Supabase is not configured for the web app.");

  const { data, error } = await supabase
    .from("site_manager_site_assignments")
    .select("site_id, master_data!inner(id, value, address, is_active)")
    .eq("manager_id", profile.id);

  // Install the supplied migration before deploying this change. The fallback
  // preserves access for existing single-site managers until then.
  if (error) {
    if (error.message.toLowerCase().includes("site_manager_site_assignments")) {
      return profile.company_name ? [{ id: profile.company_name, name: profile.company_name, address: "", isActive: true }] : [];
    }
    throw new Error(error.message);
  }

  const sites = (data ?? []).flatMap((row: any) => {
    const site = Array.isArray(row.master_data) ? row.master_data[0] : row.master_data;
    return site && site.is_active !== false ? [{ id: site.id, name: site.value, address: site.address ?? "", isActive: true }] : [];
  });
  return sites.length || !profile.company_name
    ? sites
    : [{ id: profile.company_name, name: profile.company_name, address: "", isActive: true }];
}

export async function fetchAssignedSiteNames(profile: Pick<ProfileRow, "id" | "company_name">) {
  return (await fetchAssignedSites(profile)).map((site) => site.name);
}

export function mapNotification(row: NotificationRow) {
  return {
    id: row.id,
    title: row.title,
    message: row.message,
    createdAt: row.created_at,
    roleTargets: Array.from(new Set((row.target_roles ?? []).map((role) => normalizeRole(role)))),
    read: row.is_read ?? false,
    userId: row.user_id
  };
}

export function mapAudit(row: AuditRow) {
  return {
    id: row.id,
    action: row.action,
    detail: row.detail ?? "",
    actorEmail: row.actor_name ?? "System",
    createdAt: row.created_at,
    actorRole: normalizeRole(row.actor_role)
  };
}

function visitCount(sites?: string[]) {
  const supabase = getSupabaseAdminClient();
  if (!supabase) throw new Error("Supabase is not configured for the web app.");
  const query = supabase.from("visits").select("id", { count: "exact", head: true });
  return sites ? query.in("building", sites) : query;
}

export async function fetchMonthlyTrends(sites?: string[]) {
  const [year, month] = indiaToday().split("-").map(Number);
  const formatter = new Intl.DateTimeFormat("en", { month: "short", timeZone: "UTC" });
  const firstDay = (offset: number) => new Date(Date.UTC(year, month - 1 + offset, 1));
  const boundary = (date: Date) => indiaDayBounds(date.toISOString().slice(0, 10)).todayStart.toISOString();

  return Promise.all(Array.from({ length: 6 }, async (_, index) => {
    const start = firstDay(index - 5);
    const end = firstDay(index - 4);
    const { count, error } = await visitCount(sites)
      .not("status", "in", "(CANCELLED,DENIED)")
      .gte("checked_in_at", boundary(start))
      .lt("checked_in_at", boundary(end));
    if (error || count == null) throw new Error(error?.message ?? "Missing monthly visit count");
    return { month: formatter.format(start), visitors: count };
  }));
}

export function buildReportSummary(visits: VisitRecord[], totalSites: number, totalSiteManagers: number): ReportSummary {
  const today = indiaToday();
  return {
    visitorsToday: visits.filter((visit) => formatIndiaDate(visit.checkInAt) === today).length,
    checkedIn: visits.filter((visit) => visit.status === "CHECKED_IN").length,
    checkedOut: visits.filter((visit) => visit.status === "CHECKED_OUT").length,
    totalVisitors: visits.length,
    totalSites,
    totalSiteManagers
  };
}

export async function fetchVisitSummary(sites?: string[]): Promise<Pick<ReportSummary, "visitorsToday" | "checkedIn" | "checkedOut" | "totalVisitors">> {
  const { todayStart, tomorrowStart } = indiaDayBounds();
  const todayStartIso = todayStart.toISOString();
  const tomorrowStartIso = tomorrowStart.toISOString();
  const activeVisits = () => visitCount(sites).not("status", "in", "(CANCELLED,DENIED)");

  const [total, checkedIn, checkedOut, visitorsToday] = await Promise.all([
    activeVisits(),
    visitCount(sites).eq("status", "CHECKED_IN").is("exited_at", null).gte("checked_in_at", todayStartIso).lt("checked_in_at", tomorrowStartIso),
    visitCount(sites).not("exited_at", "is", null).gte("exited_at", todayStartIso).lt("exited_at", tomorrowStartIso),
    activeVisits().gte("checked_in_at", todayStartIso).lt("checked_in_at", tomorrowStartIso)
  ]);

  for (const result of [total, checkedIn, checkedOut, visitorsToday]) {
    if (result.error) throw new Error(result.error.message);
  }

  return {
    totalVisitors: total.count ?? 0,
    checkedIn: checkedIn.count ?? 0,
    checkedOut: checkedOut.count ?? 0,
    visitorsToday: visitorsToday.count ?? 0
  };
}

export async function fetchProfiles() {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    throw new Error("Supabase is not configured for the web app.");
  }

  const primaryQuery = await supabase
    .from("profiles")
    .select("id, full_name, role, email, company_name, employee_id, phone_number, is_active")
    .order("full_name", { ascending: true });

  if (!primaryQuery.error) {
    return (primaryQuery.data ?? []) as ProfileRow[];
  }

  if (!primaryQuery.error.message?.toLowerCase().includes("employee_id")) {
    throw new Error(primaryQuery.error.message);
  }

  const fallbackQuery = await supabase
    .from("profiles")
    .select("id, full_name, role, email, company_name, phone_number, is_active")
    .order("full_name", { ascending: true });

  if (fallbackQuery.error) {
    throw new Error(fallbackQuery.error.message);
  }

  return ((fallbackQuery.data ?? []) as Omit<ProfileRow, "employee_id">[]).map((item) => ({
    employee_id: null,
    ...item
  }));
}

export async function fetchProfileByEmail(email: string) {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    throw new Error("Supabase is not configured for the web app.");
  }

  const primaryQuery = await supabase
    .from("profiles")
    .select("id, full_name, role, email, company_name, employee_id, phone_number, is_active")
    .eq("email", email.trim())
    .maybeSingle();

  if (!primaryQuery.error) return primaryQuery.data as ProfileRow | null;
  if (!primaryQuery.error.message?.toLowerCase().includes("employee_id")) {
    throw new Error(primaryQuery.error.message);
  }

  const fallbackQuery = await supabase
    .from("profiles")
    .select("id, full_name, role, email, company_name, phone_number, is_active")
    .eq("email", email.trim())
    .maybeSingle();
  if (fallbackQuery.error) throw new Error(fallbackQuery.error.message);
  return fallbackQuery.data ? { employee_id: null, ...(fallbackQuery.data as Omit<ProfileRow, "employee_id">) } : null;
}

export async function fetchVisits(options?: {
  includePhotos?: boolean;
  from?: string;
  limit?: number;
  site?: string;
  sites?: string[];
  siteOrManager?: { site: string; siteManagerId: string };
  siteManagerId?: string;
  status?: VisitRecord["status"];
  to?: string;
}) {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    throw new Error("Supabase is not configured for the web app.");
  }

  let query = supabase
    .from("visits")
    .select("id, visitor_name, company, purpose, category, mobile, email, host_user_id, host_name, building, floor, room, scheduled_at, status, checked_in_at, exited_at, checkout_method, notes, created_at")
    .order("checked_in_at", { ascending: false });

  if (options?.from) query = query.gte("checked_in_at", options.from);
  if (options?.to) query = query.lt("checked_in_at", options.to);
  if (options?.site) query = query.eq("building", options.site);
  if (options?.sites) query = query.in("building", options.sites).not("status", "in", "(CANCELLED,DENIED)");
  if (options?.siteOrManager) {
    query = query.or(
      `building.eq.${quotePostgrestValue(options.siteOrManager.site)},host_user_id.eq.${options.siteOrManager.siteManagerId}`
    );
  }
  if (options?.siteManagerId) query = query.eq("host_user_id", options.siteManagerId);
  if (options?.status === "CHECKED_IN") query = query.eq("status", "CHECKED_IN").is("exited_at", null);
  if (options?.status === "CHECKED_OUT") query = query.not("exited_at", "is", null);
  if (options?.limit) query = query.limit(options.limit);

  const { data, error } = await query;

  if (error) {
    throw new Error(error.message);
  }

  const visits = await Promise.all(
    ((data ?? []) as VisitRow[]).map((item) => mapVisitRecord(item, options?.includePhotos === true))
  );
  return visits.filter((item): item is VisitRecord => Boolean(item));
}

export async function fetchNotifications() {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    throw new Error("Supabase is not configured for the web app.");
  }

  const { data, error } = await supabase
    .from("notifications")
    .select("id, title, message, created_at, target_roles, user_id, is_read")
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? []) as NotificationRow[];
}

export async function fetchAuditLogs(limit = 30) {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    throw new Error("Supabase is not configured for the web app.");
  }

  const { data, error } = await supabase
    .from("audit_logs")
    .select("id, created_at, actor_name, actor_role, action, target_table, target_id, detail")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? []) as AuditRow[];
}

export async function fetchSites(options?: { includeImages?: boolean }): Promise<SiteRecord[]> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    throw new Error("Supabase is not configured for the web app.");
  }

  const { data, error } = await supabase
    .from("master_data")
    .select("id, kind, value, address, image_path, is_active, sort_order")
    .eq("kind", "buildings")
    .eq("is_active", true)
    .order("sort_order", { ascending: true })
    .order("value", { ascending: true });

  if (error) {
    throw new Error(error.message);
  }

  const rows = (data ?? []) as MasterDataRow[];
  const signedUrls = new Map<string, string>();
  if (options?.includeImages !== false) {
    const imagePaths = Array.from(new Set(rows.map((item) => item.image_path).filter((path): path is string => Boolean(path))));
    if (imagePaths.length) {
      const signedImages = await supabase.storage.from("site-images").createSignedUrls(imagePaths, 60 * 30);
      if (!signedImages.error) {
        signedImages.data?.forEach((item, index) => {
          if (item.signedUrl) signedUrls.set(imagePaths[index], item.signedUrl);
        });
      }
    }
  }

  return rows.map((item) => ({
        id: item.id ?? item.value,
        name: item.value,
        address: item.address ?? "",
        imageUrl: item.image_path ? signedUrls.get(item.image_path) : undefined,
        isActive: item.is_active !== false
  }));
}

export async function fetchSiteStoragePath(siteId: string) {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    throw new Error("Supabase is not configured for the web app.");
  }

  const { data, error } = await supabase
    .from("master_data")
    .select("image_path")
    .eq("id", siteId)
    .eq("kind", "buildings")
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return (data?.image_path as string | null | undefined) ?? null;
}

export async function fetchSettings(): Promise<SettingsRecord> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    throw new Error("Supabase is not configured for the web app.");
  }

  const { data, error } = await supabase
    .from("audit_logs")
    .select("detail")
    .eq("target_table", "settings")
    .eq("action", "UPDATE_SETTINGS")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  if (!data?.detail) {
    return DEFAULT_SETTINGS;
  }

  try {
    return {
      ...DEFAULT_SETTINGS,
      ...(JSON.parse(data.detail) as Partial<SettingsRecord>)
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function updateSettings(patch: Partial<SettingsRecord>, actor: { email: string }) {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    throw new Error("Supabase is not configured for the web app.");
  }

  const current = await fetchSettings();
  const next = { ...current, ...patch };

  const { error } = await supabase.from("audit_logs").insert({
    actor_name: actor.email,
    actor_role: "admin",
    action: "UPDATE_SETTINGS",
    detail: JSON.stringify(next),
    target_id: null,
    target_table: "settings"
  });

  if (error) {
    throw new Error(error.message);
  }

  return next;
}

export async function createAuditLog(input: {
  action: string;
  actorName: string;
  actorRole: AppRole;
  detail: string;
  targetId?: string | null;
  targetTable: string;
}) {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    throw new Error("Supabase is not configured for the web app.");
  }

  const { error } = await supabase.from("audit_logs").insert({
    actor_name: input.actorName,
    actor_role: input.actorRole === "site_manager" ? "host" : input.actorRole,
    action: input.action,
    detail: input.detail,
    target_id: input.targetId ?? null,
    target_table: input.targetTable
  });

  if (error) {
    throw new Error(error.message);
  }
}

export async function createNotification(input: {
  message: string;
  title: string;
  targetRoles: AppRole[];
  userId?: string | null;
}) {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    throw new Error("Supabase is not configured for the web app.");
  }

  const { error } = await supabase.from("notifications").insert({
    title: input.title,
    message: input.message,
    target_roles: input.targetRoles.map((role) => (role === "site_manager" ? "host" : role)),
    user_id: input.userId ?? null
  });

  if (error) {
    throw new Error(error.message);
  }
}
