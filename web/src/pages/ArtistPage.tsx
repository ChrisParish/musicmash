import { useMemo, useState } from 'react';
import {
  Badge,
  Box,
  Card,
  Group,
  Progress,
  SimpleGrid,
  Spoiler,
  Stack,
  Switch,
  Text,
  Title,
} from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import type { AlbumSummary } from '@musicmash/shared';
import { artistQuery } from '../api';
import { Artwork } from '../components/Artwork';
import { PageLoader, QueryError } from '../components/QueryState';
import { formatBytes, releaseYear } from '../format';

const TYPE_ORDER = ['Album', 'EP', 'Single', 'Broadcast', 'Other'];

export function ArtistPage() {
  const { artistId } = useParams({ from: '/artist/$artistId' });
  const { data: artist, error, isPending } = useQuery(artistQuery(artistId));
  const [showMissing, setShowMissing] = useState(false);

  const groups = useMemo(() => {
    const byType = new Map<string, AlbumSummary[]>();
    for (const album of artist?.albums ?? []) {
      if (!showMissing && album.trackFileCount === 0) continue;
      byType.set(album.albumType, [...(byType.get(album.albumType) ?? []), album]);
    }
    const rank = (type: string) => TYPE_ORDER.indexOf(type) + 1 || TYPE_ORDER.length + 1;
    return [...byType].sort(([a], [b]) => rank(a) - rank(b));
  }, [artist, showMissing]);

  if (isPending) return <PageLoader />;
  if (error) return <QueryError error={error} title="Unable to load artist" />;

  const hiddenCount = artist.albums.filter((a) => a.trackFileCount === 0).length;

  return (
    <Stack gap="lg">
      <Box
        pos="relative"
        m="calc(var(--mantine-spacing-lg) * -1)"
        mb={0}
        p="lg"
        style={{
          backgroundImage: artist.fanartUrl
            ? `linear-gradient(rgba(26, 27, 30, 0.75), var(--mantine-color-body)), url("${artist.fanartUrl}")`
            : undefined,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
        }}
      >
        <Group align="flex-start" wrap="nowrap" gap="lg">
          <Box w={{ base: 120, sm: 200 }} style={{ flexShrink: 0 }}>
            <Artwork src={artist.posterUrl} alt={artist.name} kind="artist" />
          </Box>
          <Stack gap="xs" style={{ minWidth: 0 }}>
            <Title order={1}>{artist.name}</Title>
            {artist.disambiguation && <Text c="dimmed">{artist.disambiguation}</Text>}
            <Group gap="xs">
              {artist.genres.slice(0, 6).map((genre) => (
                <Badge key={genre} variant="default">
                  {genre}
                </Badge>
              ))}
            </Group>
            <Text size="sm">
              {artist.albumCount} albums · {artist.trackFileCount}/{artist.trackCount} tracks ·{' '}
              {formatBytes(artist.sizeOnDisk)}
            </Text>
            {artist.overview && (
              <Spoiler maxHeight={72} showLabel="Show more" hideLabel="Show less">
                <Text size="sm" style={{ whiteSpace: 'pre-line' }}>
                  {artist.overview}
                </Text>
              </Spoiler>
            )}
          </Stack>
        </Group>
      </Box>

      <Group justify="space-between">
        <Title order={2}>Discography</Title>
        {hiddenCount > 0 && (
          <Switch
            label={`Show ${hiddenCount} without files`}
            checked={showMissing}
            onChange={(event) => setShowMissing(event.currentTarget.checked)}
          />
        )}
      </Group>

      {groups.length === 0 && <Text c="dimmed">No albums with files.</Text>}
      {groups.map(([type, albums]) => (
        <Stack key={type} gap="sm">
          <Title order={3} size="h4">
            {type}{' '}
            <Text span c="dimmed" inherit>
              ({albums.length})
            </Text>
          </Title>
          <SimpleGrid cols={{ base: 2, xs: 3, sm: 4, md: 5, lg: 6, xl: 8 }}>
            {albums.map((album) => (
              <AlbumCard key={album.id} album={album} />
            ))}
          </SimpleGrid>
        </Stack>
      ))}
    </Stack>
  );
}

export function AlbumCard({ album, artistName }: { album: AlbumSummary; artistName?: string }) {
  const percent = album.trackCount ? (album.trackFileCount / album.trackCount) * 100 : 0;
  const year = releaseYear(album.releaseDate);

  return (
    <Card
      padding="xs"
      withBorder
      opacity={album.trackFileCount === 0 ? 0.5 : 1}
      renderRoot={(props) => (
        <Link to="/album/$albumId" params={{ albumId: album.id }} {...props} />
      )}
    >
      <Card.Section>
        <Artwork src={album.coverUrl} alt={album.title} kind="album" radius="0" />
      </Card.Section>
      <Progress value={percent} size="xs" radius={0} mx="calc(var(--mantine-spacing-xs) * -1)" />
      <Text fw={600} mt="xs" lineClamp={1} title={album.title}>
        {album.title}
      </Text>
      <Text size="xs" c="dimmed" lineClamp={1}>
        {[artistName, year, `${album.trackFileCount}/${album.trackCount} tracks`]
          .filter(Boolean)
          .join(' · ')}
      </Text>
    </Card>
  );
}
