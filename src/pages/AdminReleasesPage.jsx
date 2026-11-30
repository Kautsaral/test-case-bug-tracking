import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { useAuth } from "../context/useAuth";
import { supabase } from "../lib/supabase";

const releaseStatuses = ["Draft", "In Testing", "Completed"];
const emptyForm = {
  application_name: "",
  version: "",
  release_date: "",
  environment: "",
  testing_start_date: "",
  testing_end_date: "",
  conclusion: "",
  recommendation: "",
  status: "Draft",
};

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function formatDate(value) {
  if (!value) return "Not available";
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime())
    ? "Not available"
    : date.toLocaleDateString("id-ID", { dateStyle: "medium" });
}

function getReleaseErrorMessage(error, action) {
  if (error?.code === "23502") {
    return "Field wajib belum lengkap. Periksa kembali data Release.";
  }
  if (error?.code === "23503") {
    return "Pengguna Admin tidak valid. Muat ulang sesi dan coba kembali.";
  }
  if (error?.code === "23514") {
    return "Status atau rentang tanggal tidak memenuhi aturan Release.";
  }
  if (error?.code === "42501") {
    return "Akses ditolak oleh kebijakan database. Pastikan sesi Admin masih aktif.";
  }
  console.error(`Failed to ${action} Release:`, error);
  return `Gagal ${action} Release. Silakan coba kembali.`;
}

function AdminReleasesPage() {
  const { user } = useAuth();
  const [releases, setReleases] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [feedback, setFeedback] = useState(null);

  const fetchReleases = useCallback(async ({ background = false } = {}) => {
    if (!background) setLoading(true);
    setLoadError("");
    setRefreshError("");

    try {
      const { data, error } = await supabase
        .from("releases")
        .select("id, application_name, version, release_date, environment, testing_start_date, testing_end_date, status, is_published, created_at")
        .order("created_at", { ascending: false });

      if (error) throw error;
      setReleases(data ?? []);
      return true;
    } catch (error) {
      console.error("Failed to load Releases:", error);
      if (background) {
        setRefreshError("Release berhasil disimpan, tetapi daftar gagal diperbarui. Silakan refresh.");
      } else {
        setLoadError("Gagal memuat daftar Release. Silakan coba kembali.");
      }
      return false;
    } finally {
      if (!background) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const initializeReleases = async () => {
      await fetchReleases();
    };
    initializeReleases();
  }, [fetchReleases]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setFormError("");
    setFeedback(null);

    const values = {
      application_name: form.application_name.trim(),
      version: form.version.trim(),
      release_date: form.release_date,
      environment: form.environment.trim(),
      testing_start_date: form.testing_start_date,
      testing_end_date: form.testing_end_date,
      conclusion: form.conclusion.trim() || null,
      recommendation: form.recommendation.trim() || null,
      status: form.status,
    };

    if (
      !values.application_name || !values.version || !values.release_date ||
      !values.environment || !values.testing_start_date || !values.testing_end_date
    ) {
      setFormError("Application Name, Version, Release Date, Environment, Testing Start Date, dan Testing End Date wajib diisi.");
      return;
    }

    if (
      !isValidDate(values.release_date) ||
      !isValidDate(values.testing_start_date) ||
      !isValidDate(values.testing_end_date)
    ) {
      setFormError("Masukkan tanggal Release dan periode testing yang valid.");
      return;
    }

    if (values.testing_end_date < values.testing_start_date) {
      setFormError("Testing End Date tidak boleh lebih awal daripada Testing Start Date.");
      return;
    }

    if (!releaseStatuses.includes(values.status)) {
      setFormError("Pilih status Release yang tersedia.");
      return;
    }

    if (!user?.id) {
      setFormError("Sesi Admin tidak tersedia. Silakan login kembali.");
      return;
    }

    setSaving(true);
    try {
      const { error } = await supabase
        .from("releases")
        .insert({ ...values, prepared_by: user.id });

      if (error) throw error;

      setForm(emptyForm);
      const refreshed = await fetchReleases({ background: true });
      setFeedback({
        type: refreshed ? "success" : "warning",
        message: refreshed
          ? "Release berhasil dibuat."
          : "Release berhasil dibuat, tetapi daftar gagal diperbarui. Silakan refresh.",
      });
    } catch (error) {
      setFormError(getReleaseErrorMessage(error, "membuat"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-8">
      <section>
        <p className="text-sm font-semibold text-[#6A7AB5]">Test Execution Setup</p>
        <div className="mt-1 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-slate-900">Releases</h2>
            <p className="mt-2 text-sm text-slate-500">Create and manage testing releases.</p>
          </div>
          <button
            type="button"
            onClick={() => fetchReleases()}
            disabled={loading}
            className="rounded-lg border border-[#D1D3D4] bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? "Refreshing..." : "Refresh Data"}
          </button>
        </div>
      </section>

      {feedback && (
        <p role="status" className={`rounded-lg border p-3 text-sm ${feedback.type === "success" ? "border-green-200 bg-green-50 text-green-700" : "border-[#DBA111]/30 bg-[#DBA111]/10 text-[#8A6500]"}`}>
          {feedback.message}
        </p>
      )}

      <section className="rounded-xl border border-[#D1D3D4] bg-white p-5 sm:p-6">
        <div className="mb-5">
          <h3 className="font-semibold text-slate-900">Create Release</h3>
          <p className="mt-1 text-xs text-slate-500">Prepared by is assigned from the current Admin session.</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            <label className="text-sm font-medium text-slate-700">
              Application Name <span className="text-[#EE242C]">*</span>
              <input required value={form.application_name} onChange={(event) => setForm({ ...form, application_name: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              Version <span className="text-[#EE242C]">*</span>
              <input required value={form.version} onChange={(event) => setForm({ ...form, version: event.target.value })} placeholder="e.g. 1.0.0" className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              Environment <span className="text-[#EE242C]">*</span>
              <input required value={form.environment} onChange={(event) => setForm({ ...form, environment: event.target.value })} placeholder="e.g. Staging" className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              Release Date <span className="text-[#EE242C]">*</span>
              <input type="date" required value={form.release_date} onChange={(event) => setForm({ ...form, release_date: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              Testing Start Date <span className="text-[#EE242C]">*</span>
              <input type="date" required value={form.testing_start_date} onChange={(event) => setForm({ ...form, testing_start_date: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              Testing End Date <span className="text-[#EE242C]">*</span>
              <input type="date" required value={form.testing_end_date} onChange={(event) => setForm({ ...form, testing_end_date: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              Workflow Status <span className="text-[#EE242C]">*</span>
              <select required value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15">
                {releaseStatuses.map((status) => <option key={status} value={status}>{status}</option>)}
              </select>
            </label>
            <label className="text-sm font-medium text-slate-700 md:col-span-2">
              Conclusion <span className="font-normal text-slate-400">(optional)</span>
              <textarea rows={2} value={form.conclusion} onChange={(event) => setForm({ ...form, conclusion: event.target.value })} className="mt-2 w-full resize-y rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" />
            </label>
            <label className="text-sm font-medium text-slate-700 md:col-span-2 lg:col-span-3">
              Recommendation <span className="font-normal text-slate-400">(optional)</span>
              <textarea rows={2} value={form.recommendation} onChange={(event) => setForm({ ...form, recommendation: event.target.value })} className="mt-2 w-full resize-y rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" />
            </label>
          </div>

          {formError && <p role="alert" className="rounded-lg border border-[#EE242C]/20 bg-[#EE242C]/5 p-3 text-sm text-[#EE242C]">{formError}</p>}
          <button type="submit" disabled={saving} className="rounded-lg bg-[#034694] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#023875] disabled:cursor-not-allowed disabled:opacity-60">
            {saving ? "Saving..." : "Create Release"}
          </button>
        </form>
      </section>

      {refreshError && (
        <div role="alert" className="rounded-lg border border-[#DBA111]/30 bg-white p-4 text-sm text-[#8A6500]">
          <p>{refreshError}</p>
          <button type="button" onClick={() => fetchReleases()} className="mt-2 font-semibold text-[#034694] hover:underline">Refresh list</button>
        </div>
      )}

      <section className="overflow-hidden rounded-xl border border-[#D1D3D4] bg-white">
        <div className="border-b border-slate-100 px-5 py-4 sm:px-6">
          <h3 className="font-semibold text-slate-900">All Releases</h3>
          <p className="mt-1 text-xs text-slate-500">{releases.length} release{releases.length === 1 ? "" : "s"}</p>
        </div>
        {loading ? (
          <div className="flex min-h-40 items-center justify-center"><p className="text-sm text-slate-500">Loading Releases...</p></div>
        ) : loadError ? (
          <div className="p-5"><p role="alert" className="text-sm text-[#EE242C]">{loadError}</p><button type="button" onClick={() => fetchReleases()} className="mt-3 text-sm font-semibold text-[#034694] hover:underline">Try again</button></div>
        ) : releases.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-slate-500">No Releases yet. Create a Release to get started.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[850px] text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr>
                <th className="px-5 py-3 sm:px-6">Release</th><th className="px-5 py-3">Release Date</th><th className="px-5 py-3">Testing Period</th><th className="px-5 py-3">Environment</th><th className="px-5 py-3">Workflow</th><th className="px-5 py-3">Publication</th><th className="px-5 py-3 text-right">Action</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-100">{releases.map((release) => (
                <tr key={release.id}>
                  <td className="px-5 py-4 sm:px-6"><p className="font-semibold text-slate-900">{release.application_name}</p><p className="mt-1 text-xs text-slate-500">Version {release.version}</p></td>
                  <td className="whitespace-nowrap px-5 py-4 text-xs text-slate-600">{formatDate(release.release_date)}</td>
                  <td className="whitespace-nowrap px-5 py-4 text-xs text-slate-600">{formatDate(release.testing_start_date)} – {formatDate(release.testing_end_date)}</td>
                  <td className="px-5 py-4 text-slate-600">{release.environment}</td>
                  <td className="px-5 py-4"><span className="inline-flex rounded-full bg-[#6A7AB5]/10 px-2.5 py-1 text-xs font-semibold text-[#495A96]">{release.status}</span></td>
                  <td className="px-5 py-4"><span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${release.is_published ? "bg-green-50 text-green-700" : "bg-slate-100 text-slate-600"}`}>{release.is_published ? "Published" : "Unpublished"}</span></td>
                  <td className="px-5 py-4 text-right"><Link to={`/admin/releases/${release.id}`} className="rounded-md border border-[#034694]/20 px-2.5 py-1.5 text-xs font-semibold text-[#034694] hover:bg-[#034694]/5">View</Link></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export default AdminReleasesPage;
