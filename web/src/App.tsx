import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ErrorBoundary } from './ui/ErrorBoundary';

const AdminApp = lazy(() => import('./admin/AdminApp'));
const RoomApp = lazy(() => import('./room/RoomApp'));
const Diagnostics = lazy(() => import('./diagnostics/Diagnostics'));

function Loading() {
  return (
    <div className="flex h-full items-center justify-center bg-bg">
      <div className="vx-label animate-pulse">VOXGRID</div>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <ErrorBoundary label="VOXGRID" fullscreen>
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/" element={<Navigate to="/admin" replace />} />
            <Route path="/admin/*" element={<AdminApp />} />
            <Route path="/room" element={<RoomApp />} />
            <Route path="/room/join" element={<RoomApp />} />
            <Route path="/room/:slug" element={<RoomApp />} />
            <Route path="/diagnostics" element={<Diagnostics />} />
            <Route path="*" element={<Navigate to="/admin" replace />} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
    </BrowserRouter>
  );
}
