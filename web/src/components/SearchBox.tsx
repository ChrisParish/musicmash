import { useRef, useState } from 'react';
import { Box, Combobox, Group, Loader, Text, TextInput, useCombobox } from '@mantine/core';
import { useDebouncedValue, useHotkeys } from '@mantine/hooks';
import { IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { searchQuery } from '../api';
import { player, queueFromSearch } from '../player';
import { Artwork } from './Artwork';

function Hit({
  image,
  kind,
  title,
  detail,
}: {
  image: string | null;
  kind: 'artist' | 'album';
  title: string;
  detail?: string;
}) {
  return (
    <Group gap="sm" wrap="nowrap">
      <Box w={32} style={{ flexShrink: 0 }}>
        <Artwork src={image} alt="" kind={kind} />
      </Box>
      <Box style={{ minWidth: 0 }}>
        <Text size="sm" truncate>
          {title}
        </Text>
        {detail && (
          <Text size="xs" c="dimmed" truncate>
            {detail}
          </Text>
        )}
      </Box>
    </Group>
  );
}

/** Header search with instant results; Enter without a highlighted result opens the full results page. */
export function SearchBox() {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [debounced] = useDebouncedValue(value.trim(), 200);
  const combobox = useCombobox({ onDropdownClose: () => combobox.resetSelectedOption() });
  const { data, isFetching } = useQuery(searchQuery(debounced, { limit: 5, allFiles: false }));
  const results = debounced ? data : undefined;
  const tracks = results ? queueFromSearch(results.tracks) : [];

  useHotkeys([
    ['/', () => inputRef.current?.focus()],
    ['mod+K', () => inputRef.current?.focus()],
  ]);

  const close = () => {
    combobox.closeDropdown();
    inputRef.current?.blur();
  };
  const openResultsPage = () => {
    if (!value.trim()) return;
    void navigate({ to: '/search', search: { q: value.trim() } });
    close();
  };

  const onOptionSubmit = (option: string) => {
    const [kind, rawId] = option.split(':');
    const id = Number(rawId);
    if (kind === 'artist') void navigate({ to: '/artist/$artistId', params: { artistId: id } });
    else if (kind === 'album') void navigate({ to: '/album/$albumId', params: { albumId: id } });
    else if (kind === 'track') {
      player.playQueue(
        tracks,
        tracks.findIndex((item) => item.fileId === id),
      );
    } else return openResultsPage();
    close();
  };

  const empty =
    results && results.artists.length + results.albums.length + results.tracks.length === 0;

  return (
    <Combobox
      store={combobox}
      onOptionSubmit={onOptionSubmit}
      position="bottom-end"
      width={420}
      withinPortal
    >
      <Combobox.Target>
        <TextInput
          ref={inputRef}
          value={value}
          placeholder="Search"
          aria-label="Search titles, artists and albums"
          leftSection={<IconSearch size={16} />}
          rightSection={
            isFetching ? (
              <Loader size="xs" />
            ) : (
              <Text size="xs" c="dimmed">
                /
              </Text>
            )
          }
          w={{ base: 170, sm: 320 }}
          onChange={(event) => {
            setValue(event.currentTarget.value);
            combobox.openDropdown();
            combobox.resetSelectedOption();
          }}
          onFocus={() => value && combobox.openDropdown()}
          onBlur={() => combobox.closeDropdown()}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && combobox.selectedOptionIndex < 0) {
              event.preventDefault();
              openResultsPage();
            } else if (event.key === 'Escape') {
              close();
            }
          }}
        />
      </Combobox.Target>

      <Combobox.Dropdown hidden={!results}>
        <Combobox.Options mah={480} style={{ overflowY: 'auto' }}>
          {empty && <Combobox.Empty>No matches</Combobox.Empty>}
          {results && results.artists.length > 0 && (
            <Combobox.Group label="Artists">
              {results.artists.map((artist) => (
                <Combobox.Option key={artist.id} value={`artist:${artist.id}`}>
                  <Hit image={artist.posterUrl} kind="artist" title={artist.name} />
                </Combobox.Option>
              ))}
            </Combobox.Group>
          )}
          {results && results.albums.length > 0 && (
            <Combobox.Group label="Albums">
              {results.albums.map((album) => (
                <Combobox.Option key={album.id} value={`album:${album.id}`}>
                  <Hit
                    image={album.coverUrl}
                    kind="album"
                    title={album.title}
                    detail={album.artistName}
                  />
                </Combobox.Option>
              ))}
            </Combobox.Group>
          )}
          {tracks.length > 0 && (
            <Combobox.Group label="Tracks (select to play)">
              {tracks.map((track) => (
                <Combobox.Option key={track.fileId} value={`track:${track.fileId}`}>
                  <Hit
                    image={track.coverUrl}
                    kind="album"
                    title={track.title}
                    detail={`${track.artist} · ${track.album}`}
                  />
                </Combobox.Option>
              ))}
            </Combobox.Group>
          )}
          {results && !empty && (
            <Combobox.Option value="all">
              <Text size="sm" c="dimmed">
                See all results for “{value.trim()}”
              </Text>
            </Combobox.Option>
          )}
        </Combobox.Options>
      </Combobox.Dropdown>
    </Combobox>
  );
}
