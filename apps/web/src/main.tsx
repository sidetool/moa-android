import { installPlaybackFullscreen } from "./lib/playback-fullscreen";
import { installDetailIntent } from './features/catalog/detail-intent-input';
import { installDeviceBridge, notifyDeviceReady } from "./lib/android";
import { useMediaImport } from "./api/library";
import { useBrowsingPosition } from "./lib/browsing-position";
import { Component, StrictMode, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, Outlet, RouterProvider, useMatches, useParams } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppShell } from "./features/layout/AppShell";
import { GenrePage, HomePage } from "./pages/HomePage";
import { PlayRedirect, TitlePage } from "./pages/TitlePage";
import { ProfilesPage } from "./pages/ProfilesPage";
import { HistoryPage, MePage, MyListPage, SearchPage } from "./pages/ListPages";
import { SettingsPage } from "./pages/AdminPages";
import { SourceBrowsePage } from "./pages/SourcesPage";
import { WatchPage } from "./pages/WatchPage";
import { ShortsPage } from "./pages/ShortsPage";
import { listenForWatchStatus } from "./api/watch-status";
import { listenForContinueChanges } from "./api/hide-continue";
import { listenForScenePreference, useProfiles } from "./api/queries";
import { Button, EmptyState, Spinner } from "./components/ui";
import { ApiError, currentProfileId, setCurrentProfileId } from "./lib/api";
import type { MediaType } from "@moa/shared";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "./styles/app.scss";

if (import.meta.env.VITE_MOCK === "1") {
  const { installMockApi } = await import("./api/mock");
  installMockApi();
}

const queryClient = new QueryClient({
  defaultOptions: {
    // Android may report offline while the embedded API is still available over loopback.
    mutations: { networkMode: "always" },
    queries: { networkMode: "always", staleTime: 30_000, gcTime: 10 * 60_000, retry: (count, error) => count < 1 && !(error instanceof ApiError && error.status < 500), refetchOnWindowFocus: false }
  }
});

/**
 * Android keeps its native start screen until the first usable screen commits: the first real route,
 * or a screen that can recover from failure. Never the profile spinner or a redirect's empty frame.
 * Data, artwork and metadata keep loading inside the page. `notifyDeviceReady` sends once per document.
 */
function DeviceReady() {
  useEffect(notifyDeviceReady, []);
  return null;
}

/** Recoverable failure: reload restarts the profile lookup and the first route. */
function StartupError({ title }: { title: string }) {
  return <div className="page-pad narrow"><DeviceReady /><EmptyState title={title}
    action={<Button onClick={() => location.reload()}>다시 시도</Button>} /></div>;
}

/** A render error outside the router must still leave the start screen with a way back. */
class StartupBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <StartupError title="화면을 불러오지 못했어요" /> : this.props.children; }
}

/** Wait for the local profile before mounting any route that reads profile-scoped state. */
function LocalProfile() {
  const profiles = useProfiles();
  const id = profiles.data?.[0]?.id;
  const [active, setActive] = useState(currentProfileId);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    const onRequired = () => setUnavailable(true);
    window.addEventListener("moa:profile-required", onRequired);
    return () => window.removeEventListener("moa:profile-required", onRequired);
  }, []);
  useEffect(() => {
    if (!id || unavailable || id === active) return;
    setCurrentProfileId(id);
    setActive(id);
  }, [id, active, unavailable]);
  if (unavailable || (!profiles.isPending && !id)) return <StartupError title="프로필을 불러오지 못했어요" />;
  if (!id || active !== id) return <div className="profiles"><Spinner /></div>;
  return <RouterProvider router={router} />;
}

function GenreRoute({ type }: { type?: MediaType }) {
  const { genre = "" } = useParams();
  return <GenrePage type={type} genre={decodeURIComponent(genre)} />;
}

/** Redirect routes render nothing for a frame; the start screen waits for their target. */
const REDIRECT = { redirect: true };
const redirect = (path: string, to: string) => ({ path, element: <Navigate to={to} replace />, handle: REDIRECT });

function BrowsingLayout() {
  useBrowsingPosition();
  useMediaImport();
  const redirecting = useMatches().some(match => match.handle === REDIRECT);
  return <>{!redirecting && <DeviceReady />}<Outlet /></>;
}

const router = createBrowserRouter([{ element: <BrowsingLayout />, errorElement: <StartupError title="화면을 표시하지 못했어요" />, children: [
  { path: "/profiles", element: <ProfilesPage /> },
  { path: "/watch/:episodeId", element: <WatchPage /> },
  { path: "/play/:id", element: <PlayRedirect /> },
  {
    element: <AppShell />,
    children: [
      { path: "/", element: <HomePage /> },
      redirect("/series", "/tabs/series"),
      redirect("/movies", "/tabs/movies"),
      redirect("/anime", "/tabs/anime"),
      { path: "/tabs/:tabId", element: <HomePage /> },
      { path: "/local", element: <HomePage localOnly /> },
      { path: "/local/genre/:genre", element: <GenreRoute /> },
      { path: "/series/genre/:genre", element: <GenreRoute type="series" /> },
      { path: "/movies/genre/:genre", element: <GenreRoute type="movie" /> },
      { path: "/anime/genre/:genre", element: <GenreRoute type="anime" /> },
      { path: "/title/:id", element: <TitlePage /> },
      { path: "/search", element: <SearchPage /> },
      { path: "/my-list", element: <MyListPage /> },
      { path: "/shorts", element: <ShortsPage /> },
      { path: "/history", element: <HistoryPage /> },
      redirect("/sources", "/settings#sources"),
      { path: "/sources/:id", element: <SourceBrowsePage /> },
      redirect("/library", "/settings#library"),
      redirect("/plugins", "/settings#plugins"),
      redirect("/subtitles", "/settings#subtitle-library"),
      redirect("/about", "/settings#about"),
      { path: "/settings", element: <SettingsPage /> },
      { path: "/settings/tabs", element: <SettingsPage /> },
      { path: "/me", element: <MePage /> },
      redirect("*", "/")
    ]
  }
]}]);

const disposeWatchStatus = listenForWatchStatus(queryClient);
const disposeContinueChanges = listenForContinueChanges(queryClient);
const disposeScenePreference = listenForScenePreference(queryClient);
const disposeDetailIntent = installDetailIntent(queryClient, router);
const disposeDevice = installDeviceBridge();
const disposeFullscreen = installPlaybackFullscreen(router);
if (import.meta.hot) import.meta.hot.dispose(() => { disposeDetailIntent(); disposeDevice(); disposeFullscreen(); disposeScenePreference(); disposeContinueChanges(); disposeWatchStatus(); });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <StartupBoundary><LocalProfile /></StartupBoundary>
    </QueryClientProvider>
  </StrictMode>
);
