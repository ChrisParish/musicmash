import { useMemo, useState } from 'react';
import { Card, Group, SimpleGrid, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { ArtistSummary } from '@musicmash/shared';
import { artistsQuery } from '../api';
import { Artwork } from '../components/Artwork';
import { PageLoader, QueryError } from '../components/QueryState';
import { formatBytes } from '../format';

export function ArtistsPage() {
  const { data, error, isPending } = useQuery(artistsQuery);
  const [search, setSearch] = useState('');

  const artists = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase();
    return needle ? data?.filter((a) => a.name.toLocaleLowerCase().includes(needle)) : data;
  }, [data, search]);

  return (
    <Stack>
      <Group justify="space-between">
        <Title order={2}>Artists</Title>
        <TextInput
          placeholder="Search artists"
          aria-label="Search artists"
          leftSection={<IconSearch size={16} />}
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
          w={{ base: '100%', xs: 260 }}
        />
      </Group>

      {isPending && <PageLoader />}
      {error && <QueryError error={error} title="Unable to load artists" />}
      {artists?.length === 0 && <Text c="dimmed">No artists found.</Text>}
      {artists && (
        <SimpleGrid cols={{ base: 2, xs: 3, sm: 4, md: 5, lg: 6, xl: 8 }}>
          {artists.map((artist) => (
            <ArtistCard key={artist.id} artist={artist} />
          ))}
        </SimpleGrid>
      )}
    </Stack>
  );
}

export function ArtistCard({ artist }: { artist: ArtistSummary }) {
  return (
    <Card
      padding="xs"
      withBorder
      renderRoot={(props) => (
        <Link to="/artist/$artistId" params={{ artistId: artist.id }} {...props} />
      )}
    >
      <Card.Section>
        <Artwork src={artist.posterUrl} alt={artist.name} kind="artist" radius="0" />
      </Card.Section>
      <Text fw={600} mt="xs" lineClamp={1} title={artist.name}>
        {artist.name}
      </Text>
      <Text size="xs" c="dimmed">
        {artist.trackFileCount} tracks · {formatBytes(artist.sizeOnDisk)}
      </Text>
    </Card>
  );
}
