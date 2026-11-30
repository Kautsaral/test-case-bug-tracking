import { BrowserRouter, Routes, Route } from "react-router-dom";

import HomePage from "./pages/HomePage";
import AdminLoginPage from "./pages/AdminLoginPage";
import AdminDashboardPage from "./pages/AdminDashboardPage";
import AdminModulesPage from "./pages/AdminModulesPage";
import AdminTestCasesPage from "./pages/AdminTestCasesPage";
import AdminTestCaseDetailPage from "./pages/AdminTestCaseDetailPage";
import AdminReleasesPage from "./pages/AdminReleasesPage";
import AdminReleaseDetailPage from "./pages/AdminReleaseDetailPage";
import PublicTestCasesPage from "./pages/PublicTestCasesPage";
import PublicTestCaseDetailPage from "./pages/PublicTestCaseDetailPage";
import NotFoundPage from "./pages/NotFoundPage";

import ProtectedRoute from "./components/ProtectedRoute";
import AdminLayout from "./layouts/AdminLayout";

function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/test-cases" element={<PublicTestCasesPage />} />
        <Route path="/test-cases/:id" element={<PublicTestCaseDetailPage />} />

        <Route path="/admin/login" element={<AdminLoginPage />} />

        <Route element={<ProtectedRoute />}>
          <Route path="/admin" element={<AdminLayout />}>
            <Route index element={<AdminDashboardPage />} />
            <Route path="modules" element={<AdminModulesPage />} />
            <Route path="test-cases" element={<AdminTestCasesPage />} />
            <Route path="test-cases/:id" element={<AdminTestCaseDetailPage />} />
            <Route path="releases" element={<AdminReleasesPage />} />
            <Route path="releases/:id" element={<AdminReleaseDetailPage />} />
          </Route>
        </Route>

        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
