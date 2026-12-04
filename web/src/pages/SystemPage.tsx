import type { ReactNode } from 'react';
import { Badge, Card, Group, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { systemQuery } from '../api';
import { PageLoader, QueryError } from '../components/QueryState';

export function SystemPage() {
  const { data, error, isPending } = useQuery(systemQuery);

  if (isPending) return <PageLoader />;
  if (error) return <QueryError error={error} title="Unable to reach the server" />;

  return (
    <Stack>
      <Title order={2}>System</Title>
      <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }}>
        <StatusCard title="MusicMash" ok>
          Version {data.version}
        </StatusCard>
        <StatusCard title="FFmpeg" ok={data.ffmpeg.available}>
          {data.ffmpeg.version ?? 'Not found on PATH'}
        </StatusCard>
        <StatusCard title="Lidarr" ok={data.lidarr.configured}>
          {data.lidarr.url ?? 'Set LIDARR_URL and LIDARR_API_KEY'}
        </StatusCard>
        <StatusCard title="Transcode cache" ok>
          Files kept for {data.cacheTtlHours} hours · {data.transcodeConcurrency} parallel
          conversions
        </StatusCard>
      </SimpleGrid>
    </Stack>
  );
}

function StatusCard({ title, ok, children }: { title: string; ok: boolean; children: ReactNode }) {
  return (
    <Card withBorder>
      <Group justify="space-between" mb="xs">
        <Text fw={600}>{title}</Text>
        <Badge color={ok ? 'teal' : 'red'} variant="light">
          {ok ? 'OK' : 'Attention'}
        </Badge>
      </Group>
      <Text size="sm" c="dimmed">
        {children}
      </Text>
    </Card>
  );
}
