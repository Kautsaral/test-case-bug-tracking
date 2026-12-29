import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link, useParams } from "react-router-dom";

import { supabase } from "../lib/supabase";
import ReleaseTestCaseScopeManager from "../components/ReleaseTestCaseScopeManager";

const releaseStatuses = ["Draft", "In Testing", "Completed"];
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const releaseFields = "id, application_name, version, release_date, environment, testing_start_date, testing_end_date, prepared_by, conclusion, recommendation, status, is_published, created_at, updated_at";
const releaseRegistry = new Map();
const releaseRegistryListeners = new Map();

function getMutationKey(id) {
  return id?.toLowerCase() ?? "";
}

function getReleaseRegistryEntry(releaseId) {
  const key = getMutationKey(releaseId);
  if (!releaseRegistry.has(key)) {
    releaseRegistry.set(key, {
      generation: 0,
      mutationType: null,
      mutationToken: null,
    });
  }
  return releaseRegistry.get(key);
}

function subscribeToReleaseRegistry(releaseId, listener) {
  const key = getMutationKey(releaseId);
  const listeners = releaseRegistryListeners.get(key) ?? new Set();
  listeners.add(listener);
  releaseRegistryListeners.set(key, listeners);

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) releaseRegistryListeners.delete(key);
  };
}

function updateReleaseRegistry(releaseId, update) {
  const key = getMutationKey(releaseId);
  const current = getReleaseRegistryEntry(releaseId);
  const next = update(current);
  if (next === current) return current;

  releaseRegistry.set(key, next);
  releaseRegistryListeners.get(key)?.forEach((listener) => listener());
  return next;
}

function beginReleaseMutation(releaseId, type) {
  const token = Symbol(type);
  let started = false;

  updateReleaseRegistry(releaseId, (current) => {
    if (current.mutationToken) return current;
    started = true;
    return { ...current, mutationType: type, mutationToken: token };
  });

  return started ? token : null;
}

function finishReleaseMutation(releaseId, token) {
  updateReleaseRegistry(releaseId, (current) => {
    if (current.mutationToken !== token) return current;
    return { ...current, mutationType: null, mutationToken: null };
  });
}

function invalidateReleaseFetches(releaseId) {
  return updateReleaseRegistry(releaseId, (current) => ({
    ...current,
    generation: current.generation + 1,
  })).generation;
}

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function formatDate(value, includeTime = false) {
  if (!value) return "Not available";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not available";
  return date.toLocaleString("id-ID", includeTime
    ? { dateStyle: "medium", timeStyle: "short" }
    : { dateStyle: "medium" });
}

function getErrorMessage(error, action) {
  if (error?.code === "23502") return "Field wajib belum lengkap. Periksa kembali data Release.";
  if (error?.code === "23503") return "Pengguna Admin tidak valid. Muat ulang sesi dan coba kembali.";
  if (error?.code === "23514") return "Status atau rentang tanggal tidak memenuhi aturan Release.";
  if (error?.code === "42501") return "Akses ditolak oleh kebijakan database. Pastikan sesi Admin masih aktif.";
  console.error(`Failed to ${action} Release:`, error);
  return `Gagal ${action} Release. Silakan coba kembali.`;
}

function DetailField({ label, children }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-slate-800">{children || "Not provided"}</dd>
    </div>
  );
}

function AdminReleaseDetailPage() {
  const { id } = useParams();
  const activeRouteId = useRef(id);
  const mounted = useRef(false);
  const [release, setRelease] = useState(null);
  const [loadedId, setLoadedId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [notFound, setNotFound] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(null);
  const [formError, setFormError] = useState("");
  const [feedback, setFeedback] = useState(null);
  const requestSequence = useRef(0);
  const subscribe = useCallback(
    (listener) => subscribeToReleaseRegistry(id, listener),
    [id],
  );
  const getSnapshot = useCallback(() => getReleaseRegistryEntry(id), [id]);
  const releaseRegistryState = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const observedGeneration = useRef({ id, generation: releaseRegistryState.generation });
  const saving = releaseRegistryState.mutationType === "edit";
  const publicationBusy = releaseRegistryState.mutationType === "publication";
  const mutationBusy = Boolean(releaseRegistryState.mutationToken);

  useLayoutEffect(() => {
    activeRouteId.current = id;
  }, [id]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requestSequence.current += 1;
    };
  }, []);

  const fetchRelease = useCallback(async ({ background = false } = {}) => {
    const requestId = ++requestSequence.current;
    const fetchVersion = getReleaseRegistryEntry(id).generation;
    const isCurrentRequest = () =>
      mounted.current &&
      requestId === requestSequence.current &&
      fetchVersion === getReleaseRegistryEntry(id).generation;
    if (!background) {
      setLoading(true);
      setRelease(null);
      setLoadedId(null);
      setNotFound(false);
      setLoadError("");
      setEditing(false);
      setForm(null);
      setFormError("");
      setFeedback(null);
    }
    setRefreshError("");

    if (!uuidPattern.test(id ?? "")) {
      if (isCurrentRequest()) {
        if (background) setRefreshError("ID Release tidak valid.");
        else {
          setLoadError("ID Release tidak valid.");
          setLoading(false);
        }
      }
      return null;
    }

    try {
      const { data, error } = await supabase
        .from("releases")
        .select(releaseFields)
        .eq("id", id)
        .maybeSingle();

      if (!isCurrentRequest()) return null;
      if (error) throw error;

      if (!data) {
        if (background) setRefreshError("Release tidak ditemukan saat memperbarui data.");
        else setNotFound(true);
        return null;
      }

      setRelease(data);
      setLoadedId(id);
      setNotFound(false);
      return data;
    } catch (error) {
      if (isCurrentRequest()) {
        console.error("Failed to load Release detail:", error);
        if (background) setRefreshError("Perubahan tersimpan, tetapi detail gagal diperbarui. Silakan refresh.");
        else setLoadError("Gagal memuat detail Release. Silakan coba kembali.");
      }
      return null;
    } finally {
      if (!background && isCurrentRequest()) setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    const initializeRelease = async () => {
      await fetchRelease();
    };
    initializeRelease();
    return () => {
      requestSequence.current += 1;
    };
  }, [fetchRelease]);

  useEffect(() => {
    const previous = observedGeneration.current;
    observedGeneration.current = { id, generation: releaseRegistryState.generation };

    if (previous.id === id && previous.generation !== releaseRegistryState.generation) {
      const hasCurrentDetail = loadedId === id;
      const refreshRelease = async () => {
        await fetchRelease({ background: hasCurrentDetail });
      };
      refreshRelease();
    }
  }, [fetchRelease, id, loadedId, releaseRegistryState.generation]);

  const beginEdit = () => {
    setForm({
      application_name: release.application_name ?? "",
      version: release.version ?? "",
      release_date: release.release_date ?? "",
      environment: release.environment ?? "",
      testing_start_date: release.testing_start_date ?? "",
      testing_end_date: release.testing_end_date ?? "",
      conclusion: release.conclusion ?? "",
      recommendation: release.recommendation ?? "",
      status: release.status ?? "Draft",
    });
    setFormError("");
    setFeedback(null);
    setEditing(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const cancelEdit = () => {
    setEditing(false);
    setForm(null);
    setFormError("");
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    const mutationId = id;
    if (activeRouteId.current !== mutationId || getReleaseRegistryEntry(mutationId).mutationToken) return;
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

    if (!values.application_name || !values.version || !values.release_date || !values.environment || !values.testing_start_date || !values.testing_end_date) {
      setFormError("Application Name, Version, Release Date, Environment, Testing Start Date, dan Testing End Date wajib diisi.");
      return;
    }
    if (!isValidDate(values.release_date) || !isValidDate(values.testing_start_date) || !isValidDate(values.testing_end_date)) {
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

    if (activeRouteId.current !== mutationId) return;
    const mutationToken = beginReleaseMutation(mutationId, "edit");
    if (!mutationToken) return;
    try {
      const { data, error } = await supabase
        .from("releases")
        .update(values)
        .eq("id", mutationId)
        .select(releaseFields)
        .maybeSingle();

      if (error) throw error;
      if (!data || data.id !== mutationId) {
        if (mounted.current && activeRouteId.current === mutationId) {
          setFormError("Release tidak ditemukan atau tidak berhasil diperbarui. Muat ulang data dan coba kembali.");
        }
        return;
      }

      invalidateReleaseFetches(mutationId);
      if (!mounted.current || activeRouteId.current !== mutationId) return;
      setRelease(data);
      setLoadedId(mutationId);
      setNotFound(false);
      setLoading(false);
      setEditing(false);
      setForm(null);
      setFeedback({ type: "success", message: "Release berhasil diperbarui." });
    } catch (error) {
      if (mounted.current && activeRouteId.current === mutationId) {
        setFormError(getErrorMessage(error, "memperbarui"));
      }
    } finally {
      finishReleaseMutation(mutationId, mutationToken);
    }
  };

  const handlePublicationToggle = async () => {
    if (!release || !mounted.current || activeRouteId.current !== release.id) return;
    const mutationId = release.id;
    if (getReleaseRegistryEntry(mutationId).mutationToken) return;
    const nextPublished = !release.is_published;
    const action = nextPublished ? "Publish" : "Unpublish";
    const confirmed = window.confirm(`${action} release "${release.application_name}" (version: ${release.version})?`);
    if (!confirmed) return;
    if (!mounted.current || activeRouteId.current !== mutationId) return;
    const mutationToken = beginReleaseMutation(mutationId, "publication");
    if (!mutationToken) return;

    setFeedback(null);
    setFormError("");
    try {
      const { data, error } = await supabase
        .from("releases")
        .update({ is_published: nextPublished })
        .eq("id", mutationId)
        .select(releaseFields)
        .maybeSingle();

      if (error) throw error;
      if (!data || data.id !== mutationId) {
        if (mounted.current && activeRouteId.current === mutationId) {
          setFeedback({
            type: "error",
            message: "Release tidak ditemukan atau status publikasi tidak berhasil diperbarui. Muat ulang data dan coba kembali.",
          });
        }
        return;
      }

      invalidateReleaseFetches(mutationId);
      if (!mounted.current || activeRouteId.current !== mutationId) return;
      setRelease(data);
      setLoadedId(mutationId);
      setNotFound(false);
      setLoading(false);
      setFeedback({ type: "success", message: `Release berhasil di-${nextPublished ? "publish" : "unpublish"}.` });
    } catch (error) {
      if (mounted.current && activeRouteId.current === mutationId) {
        setFeedback({ type: "error", message: getErrorMessage(error, "mengubah status publikasi") });
      }
    } finally {
      finishReleaseMutation(mutationId, mutationToken);
    }
  };

  const showingCurrentRelease = release && loadedId === id;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <Link to="/admin/releases" className="inline-flex items-center text-sm font-semibold text-[#034694] hover:underline">
        ← Back to Releases
      </Link>

      {loading || (!showingCurrentRelease && !loadError && !notFound) ? (
        <section className="flex min-h-64 items-center justify-center rounded-xl border border-[#D1D3D4] bg-white"><p className="text-sm text-slate-500">Loading Release...</p></section>
      ) : loadError ? (
        <section className="rounded-xl border border-[#EE242C]/20 bg-white p-5 sm:p-6">
          <p role="alert" className="text-sm text-[#EE242C]">{loadError}</p>
          {uuidPattern.test(id ?? "") && <button type="button" onClick={() => fetchRelease()} className="mt-3 text-sm font-semibold text-[#034694] hover:underline">Try again</button>}
        </section>
      ) : notFound ? (
        <section className="rounded-xl border border-[#D1D3D4] bg-white px-5 py-12 text-center"><h1 className="text-lg font-semibold text-slate-900">Release not found</h1><p className="mt-2 text-sm text-slate-500">The requested Release does not exist or is no longer available.</p></section>
      ) : showingCurrentRelease ? (
        <>
          {feedback && <p role={feedback.type === "error" ? "alert" : "status"} className={`rounded-lg border p-3 text-sm ${feedback.type === "success" ? "border-green-200 bg-green-50 text-green-700" : feedback.type === "warning" ? "border-[#DBA111]/30 bg-[#DBA111]/10 text-[#8A6500]" : "border-[#EE242C]/20 bg-[#EE242C]/5 text-[#EE242C]"}`}>{feedback.message}</p>}
          {refreshError && <div role="alert" className="rounded-lg border border-[#DBA111]/30 bg-white p-4 text-sm text-[#8A6500]"><p>{refreshError}</p><button type="button" onClick={() => fetchRelease({ background: true })} className="mt-2 font-semibold text-[#034694] hover:underline">Refresh detail</button></div>}

          {editing && form ? (
            <section className="rounded-xl border border-[#D1D3D4] bg-white p-5 sm:p-7">
              <div className="mb-5"><p className="text-sm font-semibold text-[#6A7AB5]">Release Management</p><h1 className="mt-1 text-2xl font-bold text-slate-900">Edit Release</h1></div>
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="grid gap-4 md:grid-cols-2">
                  <label className="text-sm font-medium text-slate-700">Application Name <span className="text-[#EE242C]">*</span><input required value={form.application_name} onChange={(event) => setForm({ ...form, application_name: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" /></label>
                  <label className="text-sm font-medium text-slate-700">Version <span className="text-[#EE242C]">*</span><input required value={form.version} onChange={(event) => setForm({ ...form, version: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" /></label>
                  <label className="text-sm font-medium text-slate-700">Environment <span className="text-[#EE242C]">*</span><input required value={form.environment} onChange={(event) => setForm({ ...form, environment: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" /></label>
                  <label className="text-sm font-medium text-slate-700">Release Date <span className="text-[#EE242C]">*</span><input type="date" required value={form.release_date} onChange={(event) => setForm({ ...form, release_date: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" /></label>
                  <label className="text-sm font-medium text-slate-700">Testing Start Date <span className="text-[#EE242C]">*</span><input type="date" required value={form.testing_start_date} onChange={(event) => setForm({ ...form, testing_start_date: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" /></label>
                  <label className="text-sm font-medium text-slate-700">Testing End Date <span className="text-[#EE242C]">*</span><input type="date" required value={form.testing_end_date} onChange={(event) => setForm({ ...form, testing_end_date: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" /></label>
                  <label className="text-sm font-medium text-slate-700">Workflow Status <span className="text-[#EE242C]">*</span><select required value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15">{releaseStatuses.map((status) => <option key={status} value={status}>{status}</option>)}</select></label>
                  <label className="text-sm font-medium text-slate-700 md:col-span-2">Conclusion <span className="font-normal text-slate-400">(optional)</span><textarea rows={3} value={form.conclusion} onChange={(event) => setForm({ ...form, conclusion: event.target.value })} className="mt-2 w-full resize-y rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" /></label>
                  <label className="text-sm font-medium text-slate-700 md:col-span-2">Recommendation <span className="font-normal text-slate-400">(optional)</span><textarea rows={3} value={form.recommendation} onChange={(event) => setForm({ ...form, recommendation: event.target.value })} className="mt-2 w-full resize-y rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" /></label>
                </div>
                {formError && <p role="alert" className="rounded-lg border border-[#EE242C]/20 bg-[#EE242C]/5 p-3 text-sm text-[#EE242C]">{formError}</p>}
                <div className="flex flex-wrap gap-2"><button type="submit" disabled={mutationBusy} className="rounded-lg bg-[#034694] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#023875] disabled:cursor-not-allowed disabled:opacity-60">{saving ? "Saving..." : "Save Changes"}</button><button type="button" onClick={cancelEdit} disabled={mutationBusy} className="rounded-lg border border-[#D1D3D4] px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60">Cancel</button></div>
              </form>
            </section>
          ) : (
            <>
              <section className="rounded-xl border border-[#D1D3D4] bg-white p-5 sm:p-7">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div><p className="text-sm font-semibold text-[#6A7AB5]">Release {release.version}</p><h1 className="mt-2 text-2xl font-bold tracking-tight text-slate-900">{release.application_name}</h1></div>
                  <div className="flex flex-wrap gap-2"><span className="inline-flex rounded-full bg-[#6A7AB5]/10 px-3 py-1.5 text-xs font-semibold text-[#495A96]">{release.status}</span><span className={`inline-flex rounded-full px-3 py-1.5 text-xs font-semibold ${release.is_published ? "bg-green-50 text-green-700" : "bg-slate-100 text-slate-600"}`}>{release.is_published ? "Published" : "Unpublished"}</span></div>
                </div>
                <dl className="mt-7 grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-3">
                  <DetailField label="Release Date">{formatDate(release.release_date)}</DetailField>
                  <DetailField label="Environment">{release.environment}</DetailField>
                  <DetailField label="Testing Start Date">{formatDate(release.testing_start_date)}</DetailField>
                  <DetailField label="Testing End Date">{formatDate(release.testing_end_date)}</DetailField>
                  <DetailField label="Prepared By User ID">{release.prepared_by}</DetailField>
                  <DetailField label="Created Date">{formatDate(release.created_at, true)}</DetailField>
                  <DetailField label="Updated Date">{formatDate(release.updated_at, true)}</DetailField>
                  <div className="sm:col-span-2"><DetailField label="Conclusion">{release.conclusion?.trim() || "No conclusion provided."}</DetailField></div>
                  <div className="sm:col-span-2"><DetailField label="Recommendation">{release.recommendation?.trim() || "No recommendation provided."}</DetailField></div>
                </dl>
              </section>
              <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#D1D3D4] bg-white p-5">
                <div><h2 className="font-semibold text-slate-900">Release Actions</h2><p className="mt-1 text-xs text-slate-500">Workflow status and publication are managed independently.</p></div>
                <div className="flex flex-wrap gap-2"><button type="button" onClick={beginEdit} disabled={mutationBusy} className="rounded-lg border border-[#D1D3D4] px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Edit Release</button><button type="button" onClick={handlePublicationToggle} disabled={mutationBusy} className="rounded-lg border border-[#034694]/20 px-3 py-2 text-sm font-semibold text-[#034694] hover:bg-[#034694]/5 disabled:cursor-not-allowed disabled:opacity-50">{publicationBusy ? "Saving..." : release.is_published ? "Unpublish" : "Publish"}</button></div>
              </section>
              <Link to={`/admin/test-executions?release=${encodeURIComponent(release.id)}`} className="inline-flex rounded-lg bg-[#034694] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#023875]">
                Record or View Test Executions
              </Link>
              <ReleaseTestCaseScopeManager key={release.id} releaseId={release.id} />
            </>
          )}
        </>
      ) : null}
    </div>
  );
}

export default AdminReleaseDetailPage;
