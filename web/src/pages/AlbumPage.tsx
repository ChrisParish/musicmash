import { Fragment } from 'react';
import {
  ActionIcon,
  Anchor,
  Badge,
  Box,
  Breadcrumbs,
  Button,
  Group,
  Menu,
  Select,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { useLocalStorage } from '@mantine/hooks';
import {
  IconDownload,
  IconFileZip,
  IconPlayerPauseFilled,
  IconPlayerPlayFilled,
  IconTransform,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import type { AlbumTrack, TrackCredit, TranscodePreset } from '@musicmash/shared';
import { albumCreditsQuery, albumQuery } from '../api';
import { Artwork } from '../components/Artwork';
import { CreditLine } from '../components/CreditLine';
import { JobCard } from '../components/JobCard';
import { PageLoader, QueryError } from '../components/QueryState';
import { formatBytes, formatDuration, releaseYear } from '../format';
import { jobsQuery, presetsQuery, useCreateJob } from '../jobs';
import { player, usePlayer, type QueueItem } from '../player';

function groupPresets(presets: TranscodePreset[]) {
  const groups = new Map<string, { value: string; label: string }[]>();
  for (const { group, id, label } of presets) {
    groups.set(group, [...(groups.get(group) ?? []), { value: id, label }]);
  }
  return [...groups].map(([group, items]) => ({ group, items }));
}

export function AlbumPage() {
  const { albumId } = useParams({ from: '/album/$albumId' });
  const { data: album, error, isPending } = useQuery(albumQuery(albumId));
  const { data: credits } = useQuery(albumCreditsQuery(albumId));
  const { data: presets = [] } = useQuery(presetsQuery);
  const { data: jobs = [] } = useQuery(jobsQuery);
  const createJob = useCreateJob();
  const currentFileId = usePlayer((state) => state.queue[state.index]?.fileId ?? null);
  const playing = usePlayer((state) => state.playing);
  const [presetId, setPresetId] = useLocalStorage({
    key: 'musicmash.preset',
    defaultValue: 'mp3-320',
  });

  if (isPending) return <PageLoader />;
  if (error) return <QueryError error={error} title="Unable to load album" />;

  const preset = presets.find((candidate) => candidate.id === presetId);
  const albumJobs = jobs.filter((job) => job.albumId === album.id);
  const convert = (kind: 'album' | 'track', id: number) =>
    preset && createJob.mutate({ kind, id, preset: preset.id });
  const creditFor = (trackId: number) => credits?.tracks[trackId];
  const creditSources = new Set(Object.values(credits?.tracks ?? {}).map((c) => c.source));
  const queue: QueueItem[] = album.tracks.flatMap((track) =>
    track.file
      ? [
          {
            fileId: track.file.id,
            title: track.title,
            artist: creditFor(track.id)?.credit || album.artistName,
            album: album.title,
            albumId: album.id,
            coverUrl: album.coverUrl,
            durationMs: track.duration,
            extension: track.file.extension,
            codec: track.file.codec,
          },
        ]
      : [],
  );
  const playTrack = (fileId: number) => {
    if (fileId === currentFileId) player.toggle();
    else
      player.playQueue(
        queue,
        queue.findIndex((item) => item.fileId === fileId),
      );
  };

  const qualities = [...new Set(album.tracks.flatMap((t) => (t.file ? [t.file.quality] : [])))];
  const multiDisc = album.media.length > 1;
  const details = [
    releaseYear(album.releaseDate),
    [album.albumType, ...album.secondaryTypes].join(' + '),
    album.duration > 0 && formatDuration(album.duration),
  ].filter(Boolean);

  return (
    <Stack gap="lg">
      <Breadcrumbs>
        <Anchor renderRoot={(props) => <Link to="/" {...props} />}>Artists</Anchor>
        <Anchor
          renderRoot={(props) => (
            <Link to="/artist/$artistId" params={{ artistId: album.artistId }} {...props} />
          )}
        >
          {album.artistName}
        </Anchor>
        <Text>{album.title}</Text>
      </Breadcrumbs>

      <Group align="flex-start" wrap="nowrap" gap="lg">
        <Box w={{ base: 120, sm: 240 }} style={{ flexShrink: 0 }}>
          <Artwork src={album.coverUrl} alt={album.title} kind="album" />
        </Box>
        <Stack gap="xs" style={{ minWidth: 0 }}>
          <Title order={1}>
            {album.title}
            {album.disambiguation && (
              <Text span c="dimmed" inherit fw={400}>
                {' '}
                ({album.disambiguation})
              </Text>
            )}
          </Title>
          <Text c="dimmed">{details.join(' · ')}</Text>
          <Group gap="xs">
            {album.genres.slice(0, 6).map((genre) => (
              <Badge key={genre} variant="default">
                {genre}
              </Badge>
            ))}
          </Group>
          <Text size="sm">
            {album.trackFileCount}/{album.trackCount} tracks · {formatBytes(album.sizeOnDisk)}
          </Text>
          <Group gap="xs">
            {qualities.map((quality) => (
              <Badge key={quality}>{quality}</Badge>
            ))}
          </Group>
          {album.trackFileCount > 0 && (
            <Group mt="xs" align="flex-end">
              <Button
                leftSection={<IconPlayerPlayFilled size={18} />}
                onClick={() => player.playQueue(queue)}
              >
                Play album
              </Button>
              <Button
                variant="default"
                component="a"
                href={`/api/download/album/${album.id}`}
                download
                leftSection={<IconFileZip size={18} />}
              >
                Download ZIP
              </Button>
              <Select
                label="Convert to"
                data={groupPresets(presets)}
                value={preset ? presetId : null}
                onChange={(value) => value && setPresetId(value)}
                allowDeselect={false}
                maxDropdownHeight={360}
                w={240}
              />
              <Button
                variant="light"
                leftSection={<IconTransform size={18} />}
                disabled={!preset}
                loading={createJob.isPending}
                onClick={() => convert('album', album.id)}
              >
                Convert album
              </Button>
            </Group>
          )}
          {createJob.error && (
            <Text size="sm" c="red">
              {createJob.error.message}
            </Text>
          )}
        </Stack>
      </Group>

      {albumJobs.length > 0 && (
        <Stack gap="xs">
          {albumJobs.map((job) => (
            <JobCard key={job.id} job={job} />
          ))}
        </Stack>
      )}

      <Table.ScrollContainer minWidth={720}>
        <Table highlightOnHover verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
              <Table.Th w={44} />
              <Table.Th w={48}>#</Table.Th>
              <Table.Th>Title</Table.Th>
              <Table.Th w={80}>Duration</Table.Th>
              <Table.Th w={110}>Format</Table.Th>
              <Table.Th w={100}>Bitrate</Table.Th>
              <Table.Th w={130}>Sample</Table.Th>
              <Table.Th w={90} ta="right">
                Size
              </Table.Th>
              <Table.Th w={48} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {album.tracks.map((track, index) => {
              const medium = album.media.find((m) => m.number === track.mediumNumber);
              const newMedium =
                multiDisc && album.tracks[index - 1]?.mediumNumber !== track.mediumNumber;
              return (
                <Fragment key={track.id}>
                  {newMedium && (
                    <Table.Tr>
                      <Table.Td colSpan={9} fw={600} bg="dark.6">
                        {[`Disc ${track.mediumNumber}`, medium?.format, medium?.name]
                          .filter(Boolean)
                          .join(' · ')}
                      </Table.Td>
                    </Table.Tr>
                  )}
                  <TrackRow
                    track={track}
                    credit={creditFor(track.id)}
                    albumArtist={album.artistName}
                    preset={preset}
                    current={track.file !== null && track.file.id === currentFileId}
                    playing={playing}
                    onPlay={playTrack}
                    onConvert={(fileId) => convert('track', fileId)}
                  />
                </Fragment>
              );
            })}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {creditSources.size > 0 && (
        <Text size="xs" c="dimmed">
          Track artists from{' '}
          {[...creditSources]
            .map((source) =>
              source === 'musicbrainz' ? 'MusicBrainz' : source === 'tags' ? 'file tags' : 'Lidarr',
            )
            .join(', ')}
        </Text>
      )}
    </Stack>
  );
}

function TrackRow({
  track,
  credit,
  albumArtist,
  preset,
  current,
  playing,
  onPlay,
  onConvert,
}: {
  track: AlbumTrack;
  credit: TrackCredit | undefined;
  albumArtist: string;
  preset: TranscodePreset | undefined;
  current: boolean;
  playing: boolean;
  onPlay: (fileId: number) => void;
  onConvert: (fileId: number) => void;
}) {
  const { file } = track;
  const sample = [file?.sampleRate, file?.bitDepth].filter(Boolean).join(' / ');
  const showPause = current && playing;

  return (
    <Table.Tr
      c={file ? undefined : 'dimmed'}
      bg={current ? 'var(--mantine-primary-color-light)' : undefined}
      aria-current={current || undefined}
    >
      <Table.Td>
        {file && (
          <ActionIcon
            variant={current ? 'filled' : 'subtle'}
            radius="xl"
            onClick={() => onPlay(file.id)}
            aria-label={`${showPause ? 'Pause' : 'Play'} ${track.title}`}
          >
            {showPause ? <IconPlayerPauseFilled size={16} /> : <IconPlayerPlayFilled size={16} />}
          </ActionIcon>
        )}
      </Table.Td>
      <Table.Td>{track.trackNumber}</Table.Td>
      <Table.Td>
        {track.title}
        {track.explicit && (
          <Badge size="xs" variant="outline" color="gray" ml="xs">
            E
          </Badge>
        )}
        {credit && credit.credit !== albumArtist && (
          <Text size="xs" c="dimmed">
            <CreditLine credit={credit} />
          </Text>
        )}
      </Table.Td>
      <Table.Td>{formatDuration(track.duration)}</Table.Td>
      <Table.Td>
        {file ? (
          <Badge variant="light" title={file.extension.toUpperCase()}>
            {file.quality}
          </Badge>
        ) : (
          <Badge variant="light" color="gray">
            Missing
          </Badge>
        )}
      </Table.Td>
      <Table.Td>{file?.bitrate ?? ''}</Table.Td>
      <Table.Td>{sample}</Table.Td>
      <Table.Td ta="right">{file ? formatBytes(file.size) : ''}</Table.Td>
      <Table.Td>
        {file && (
          <Menu position="bottom-end" withinPortal>
            <Menu.Target>
              <ActionIcon variant="subtle" aria-label={`Download ${track.title}`}>
                <IconDownload size={18} />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item
                component="a"
                href={`/api/download/track/${file.id}`}
                download
                leftSection={<IconDownload size={16} />}
              >
                Original ({file.extension.toUpperCase()})
              </Menu.Item>
              <Menu.Item
                leftSection={<IconTransform size={16} />}
                disabled={!preset}
                onClick={() => onConvert(file.id)}
              >
                Convert to {preset?.label ?? '…'}
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        )}
      </Table.Td>
    </Table.Tr>
  );
}
