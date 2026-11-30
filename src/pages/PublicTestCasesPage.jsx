import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";

import PublicLayout from "../layouts/PublicLayout";
import { supabase } from "../lib/supabase";

function PublicTestCasesPage() {
  const [testCases, setTestCases] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const fetchTestCases = useCallback(async () => {
    setLoading(true);
    setLoadError("");

    try {
      const { data, error } = await supabase
        .from("test_cases")
        .select("id, tc_code, title, description, priority, module_id, modules!inner(name)")
        .eq("is_published", true)
        .eq("modules.is_published", true)
        .order("tc_code", { ascending: true });

      if (error) throw error;
      setTestCases(data ?? []);
    } catch (error) {
      console.error("Failed to load public Test Cases:", error);
      setLoadError("Gagal memuat Test Cases publik. Silakan coba kembali.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const initializeTestCases = async () => {
      await fetchTestCases();
    };

    initializeTestCases();
  }, [fetchTestCases]);

  return (
    <PublicLayout>
      <div className="mx-auto max-w-5xl space-y-6">
        <section>
          <p className="text-sm font-semibold uppercase tracking-wider text-[#6A7AB5]">
            Public Test Workspace
          </p>
          <div className="mt-2 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
                Published Test Cases
              </h1>
              <p className="mt-2 text-sm text-slate-600">
                Browse test scenarios from published Modules.
              </p>
            </div>
            <button
              type="button"
              onClick={fetchTestCases}
              disabled={loading}
              className="rounded-lg border border-[#D1D3D4] bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              Refresh Data
            </button>
          </div>
        </section>

        {loading ? (
          <section className="flex min-h-48 items-center justify-center rounded-xl border border-[#D1D3D4] bg-white">
            <p className="text-sm text-slate-500">Loading published Test Cases...</p>
          </section>
        ) : loadError ? (
          <section className="rounded-xl border border-[#EE242C]/20 bg-white p-5">
            <p role="alert" className="text-sm text-[#EE242C]">{loadError}</p>
            <button
              type="button"
              onClick={fetchTestCases}
              className="mt-3 text-sm font-semibold text-[#034694] hover:underline"
            >
              Try again
            </button>
          </section>
        ) : testCases.length === 0 ? (
          <section className="rounded-xl border border-[#D1D3D4] bg-white px-5 py-12 text-center">
            <p className="text-sm text-slate-500">No published Test Cases are available.</p>
          </section>
        ) : (
          <section className="overflow-hidden rounded-xl border border-[#D1D3D4] bg-white">
            <div className="border-b border-slate-100 px-5 py-4 sm:px-6">
              <p className="text-xs text-slate-500">
                {testCases.length} published Test Case{testCases.length === 1 ? "" : "s"}
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th scope="col" className="px-5 py-3 sm:px-6">Test Case</th>
                    <th scope="col" className="px-5 py-3">Module</th>
                    <th scope="col" className="px-5 py-3">Priority</th>
                    <th scope="col" className="px-5 py-3 text-right sm:px-6">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {testCases.map((testCase) => (
                    <tr key={testCase.id}>
                      <td className="max-w-md px-5 py-4 sm:px-6">
                        <p className="font-semibold text-slate-900">{testCase.title}</p>
                        <p className="mt-1 text-xs text-slate-500">{testCase.tc_code}</p>
                        {testCase.description && (
                          <p className="mt-2 line-clamp-2 text-xs leading-5 text-slate-600">
                            {testCase.description}
                          </p>
                        )}
                      </td>
                      <td className="px-5 py-4 text-slate-700">{testCase.modules?.name}</td>
                      <td className="px-5 py-4">
                        <span className="inline-flex rounded-full bg-[#DBA111]/10 px-2.5 py-1 text-xs font-semibold text-[#8A6500]">
                          {testCase.priority}
                        </span>
                      </td>
                      <td className="px-5 py-4 text-right sm:px-6">
                        <Link
                          to={`/test-cases/${testCase.id}`}
                          className="text-xs font-semibold text-[#034694] hover:underline"
                        >
                          View details
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>
    </PublicLayout>
  );
}

export default PublicTestCasesPage;
