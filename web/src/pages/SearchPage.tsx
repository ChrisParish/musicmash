import { useState } from 'react';
import {
  ActionIcon,
  Anchor,
  Badge,
  Group,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useDebouncedCallback } from '@mantine/hooks';
import { IconPlayerPauseFilled, IconPlayerPlayFilled, IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import type { SearchResults } from '@musicmash/shared';
import { searchQuery } from '../api';
import { PageLoader, QueryError } from '../components/QueryState';
import { formatDuration } from '../format';
import { player, queueFromSearch, usePlayer } from '../player';
import { AlbumCard } from './ArtistPage';
import { ArtistCard } from './ArtistsPage';

const LIMIT = 50;

export function SearchPage() {
  const { q = '', files } = useSearch({ from: '/search' });
  const navigate = useNavigate({ from: '/search' });
  const allFiles = files === 'all';
  const { data, error, isPending, isFetching } = useQuery(
    searchQuery(q, { limit: LIMIT, allFiles }),
  );

  // The input follows the URL, except while the user's own typing is being committed to it.
  const [input, setInput] = useState(q);
  const [committed, setCommitted] = useState(q);
  if (q !== committed) {
    setCommitted(q);
    setInput(q);
  }
  const commit = useDebouncedCallback((value: string) => {
    setCommitted(value.trim());
    void navigate({ search: (prev) => ({ ...prev, q: value.trim() || undefined }), replace: true });
  }, 300);

  return (
    <Stack>
      <Title order={2}>Search</Title>
      <Group align="flex-end">
        <TextInput
          value={input}
          onChange={(event) => {
            setInput(event.currentTarget.value);
            commit(event.currentTarget.value);
          }}
          placeholder='e.g. artist:pogues "new york"'
          aria-label="Search titles, artists and albums"
          leftSection={<IconSearch size={16} />}
          autoFocus={!q}
          style={{ flex: 1, maxWidth: 560 }}
        />
        <Switch
          label="Only with files"
          checked={!allFiles}
          onChange={(event) =>
            void navigate({
              search: (prev) => ({
                ...prev,
                files: event.currentTarget.checked ? undefined : 'all',
              }),
              replace: true,
            })
          }
        />
      </Group>
      <Text size="sm" c="dimmed">
        Words match titles, artists (including featured artists) and albums, tolerating typos and
        accents. Narrow a word to one field with <code>artist:</code>, <code>album:</code> or{' '}
        <code>title:</code>, and use quotes for an exact phrase.
      </Text>

      {q && isPending && <PageLoader />}
      {error && <QueryError error={error} title="Search failed" />}
      {q && data && (
        <Stack gap="xl" opacity={isFetching ? 0.7 : 1}>
          <Results results={data} />
        </Stack>
      )}
    </Stack>
  );
}

function SectionTitle({ label, shown, total }: { label: string; shown: number; total: number }) {
  return (
    <Group gap="xs" align="baseline">
      <Title order={3}>{label}</Title>
      <Text c="dimmed" size="sm">
        {total > shown ? `${shown} of ${total}; refine the search to see more` : total}
      </Text>
    </Group>
  );
}

function Results({ results }: { results: SearchResults }) {
  const { artists, albums, tracks, totals } = results;
  const currentFileId = usePlayer((state) => state.queue[state.index]?.fileId ?? null);
  const playing = usePlayer((state) => state.playing);
  const queue = queueFromSearch(tracks);

  if (totals.artists + totals.albums + totals.tracks === 0) {
    return <Text c="dimmed">No matches.</Text>;
  }

  return (
    <>
      {artists.length > 0 && (
        <Stack gap="sm">
          <SectionTitle label="Artists" shown={artists.length} total={totals.artists} />
          <SimpleGrid cols={{ base: 2, xs: 3, sm: 4, md: 5, lg: 6, xl: 8 }}>
            {artists.map((artist) => (
              <ArtistCard key={artist.id} artist={artist} />
            ))}
          </SimpleGrid>
        </Stack>
      )}

      {albums.length > 0 && (
        <Stack gap="sm">
          <SectionTitle label="Albums" shown={albums.length} total={totals.albums} />
          <SimpleGrid cols={{ base: 2, xs: 3, sm: 4, md: 5, lg: 6, xl: 8 }}>
            {albums.map((album) => (
              <AlbumCard key={album.id} album={album} artistName={album.artistName} />
            ))}
          </SimpleGrid>
        </Stack>
      )}

      {tracks.length > 0 && (
        <Stack gap="sm">
          <SectionTitle label="Tracks" shown={tracks.length} total={totals.tracks} />
          <Table.ScrollContainer minWidth={640}>
            <Table highlightOnHover verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th w={44} />
                  <Table.Th>Title</Table.Th>
                  <Table.Th>Album</Table.Th>
                  <Table.Th w={80}>Duration</Table.Th>
                  <Table.Th w={110}>Format</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {tracks.map((track) => {
                  const current = track.file !== null && track.file.id === currentFileId;
                  const showPause = current && playing;
                  return (
                    <Table.Tr
                      key={track.id}
                      c={track.file ? undefined : 'dimmed'}
                      bg={current ? 'var(--mantine-primary-color-light)' : undefined}
                      aria-current={current || undefined}
                    >
                      <Table.Td>
                        {track.file && (
                          <ActionIcon
                            variant={current ? 'filled' : 'subtle'}
                            radius="xl"
                            aria-label={`${showPause ? 'Pause' : 'Play'} ${track.title}`}
                            onClick={() =>
                              current
                                ? player.toggle()
                                : player.playQueue(
                                    queue,
                                    queue.findIndex((item) => item.fileId === track.file!.id),
                                  )
                            }
                          >
                            {showPause ? (
                              <IconPlayerPauseFilled size={16} />
                            ) : (
                              <IconPlayerPlayFilled size={16} />
                            )}
                          </ActionIcon>
                        )}
                      </Table.Td>
                      <Table.Td>
                        <Text size="sm">{track.title}</Text>
                        <Text size="xs" c="dimmed">
                          {track.credit}
                        </Text>
                      </Table.Td>
                      <Table.Td>
                        <Anchor
                          size="sm"
                          renderRoot={(props) => (
                            <Link
                              to="/album/$albumId"
                              params={{ albumId: track.albumId }}
                              {...props}
                            />
                          )}
                        >
                          {track.albumTitle}
                        </Anchor>
                        {track.albumArtist !== track.credit && (
                          <Text size="xs" c="dimmed">
                            {track.albumArtist}
                          </Text>
                        )}
                      </Table.Td>
                      <Table.Td>{formatDuration(track.duration)}</Table.Td>
                      <Table.Td>
                        {track.file ? (
                          <Badge variant="light">{track.file.quality}</Badge>
                        ) : (
                          <Badge variant="light" color="gray">
                            Missing
                          </Badge>
                        )}
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </Stack>
      )}
    </>
  );
}
