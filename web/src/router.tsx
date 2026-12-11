import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { Text } from '@mantine/core';
import { App } from './App';
import { ActivityPage } from './pages/ActivityPage';
import { AlbumPage } from './pages/AlbumPage';
import { ArtistPage } from './pages/ArtistPage';
import { ArtistsPage } from './pages/ArtistsPage';
import { SearchPage } from './pages/SearchPage';
import { SystemPage } from './pages/SystemPage';

const idParam = (value: string) => {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new Error(`Invalid id "${value}"`);
  return id;
};

const rootRoute = createRootRoute({
  component: App,
  notFoundComponent: () => <Text c="dimmed">Page not found.</Text>,
});

const artistsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: ArtistsPage,
});

const artistRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/artist/$artistId',
  params: {
    parse: ({ artistId }) => ({ artistId: idParam(artistId) }),
    stringify: ({ artistId }) => ({ artistId: String(artistId) }),
  },
  component: ArtistPage,
});

const albumRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/album/$albumId',
  params: {
    parse: ({ albumId }) => ({ albumId: idParam(albumId) }),
    stringify: ({ albumId }) => ({ albumId: String(albumId) }),
  },
  component: AlbumPage,
});

const activityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/activity',
  component: ActivityPage,
});

const searchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/search',
  validateSearch: (search: Record<string, unknown>): { q?: string; files?: 'all' } => ({
    q: typeof search.q === 'string' && search.q.trim() ? search.q.slice(0, 200) : undefined,
    files: search.files === 'all' ? 'all' : undefined,
  }),
  component: SearchPage,
});

const systemRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/system',
  component: SystemPage,
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    artistsRoute,
    artistRoute,
    albumRoute,
    activityRoute,
    searchRoute,
    systemRoute,
  ]),
  defaultErrorComponent: ({ error }) => (
    <Text c="red">{error instanceof Error ? error.message : 'Something went wrong'}</Text>
  ),
  scrollRestoration: true,
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
