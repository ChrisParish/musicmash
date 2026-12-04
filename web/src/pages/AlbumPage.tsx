import { Fragment } from 'react';
import {
  ActionIcon,
  Anchor,
  Badge,
  Box,
  Breadcrumbs,
  Button,
  Group,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { IconDownload, IconFileZip } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import type { AlbumTrack } from '@musicmash/shared';
import { albumQuery } from '../api';
import { Artwork } from '../components/Artwork';
import { PageLoader, QueryError } from '../components/QueryState';
import { formatBytes, formatDuration, releaseYear } from '../format';

export function AlbumPage() {
  const { albumId } = useParams({ from: '/album/$albumId' });
  const { data: album, error, isPending } = useQuery(albumQuery(albumId));

  if (isPending) return <PageLoader />;
  if (error) return <QueryError error={error} title="Unable to load album" />;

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
            <Group mt="xs">
              <Button
                component="a"
                href={`/api/download/album/${album.id}`}
                download
                leftSection={<IconFileZip size={18} />}
              >
                Download ZIP
              </Button>
            </Group>
          )}
        </Stack>
      </Group>

      <Table.ScrollContainer minWidth={720}>
        <Table highlightOnHover verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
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
                      <Table.Td colSpan={8} fw={600} bg="dark.6">
                        {[`Disc ${track.mediumNumber}`, medium?.format, medium?.name]
                          .filter(Boolean)
                          .join(' · ')}
                      </Table.Td>
                    </Table.Tr>
                  )}
                  <TrackRow track={track} />
                </Fragment>
              );
            })}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Stack>
  );
}

function TrackRow({ track }: { track: AlbumTrack }) {
  const { file } = track;
  const sample = [file?.sampleRate, file?.bitDepth].filter(Boolean).join(' / ');

  return (
    <Table.Tr c={file ? undefined : 'dimmed'}>
      <Table.Td>{track.trackNumber}</Table.Td>
      <Table.Td>
        {track.title}
        {track.explicit && (
          <Badge size="xs" variant="outline" color="gray" ml="xs">
            E
          </Badge>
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
          <ActionIcon
            component="a"
            href={`/api/download/track/${file.id}`}
            download
            variant="subtle"
            aria-label={`Download ${track.title}`}
            title="Download original file"
          >
            <IconDownload size={18} />
          </ActionIcon>
        )}
      </Table.Td>
    </Table.Tr>
  );
}
