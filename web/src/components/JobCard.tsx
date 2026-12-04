import {
  ActionIcon,
  Anchor,
  Badge,
  Card,
  Group,
  Progress,
  Stack,
  Text,
  Tooltip,
} from '@mantine/core';
import { IconDownload, IconPlayerStop, IconX } from '@tabler/icons-react';
import { Link } from '@tanstack/react-router';
import type { JobInfo, JobStatus } from '@musicmash/shared';
import { formatBytes } from '../format';
import { isActive, useDeleteJob } from '../jobs';

const STATUS_COLORS: Record<JobStatus, string> = {
  queued: 'gray',
  running: 'blue',
  done: 'teal',
  failed: 'red',
  cancelled: 'yellow',
};

export function JobCard({ job, showAlbumLink = false }: { job: JobInfo; showAlbumLink?: boolean }) {
  const remove = useDeleteJob();
  const active = isActive(job);
  const percent = Math.round(job.progress * 100);

  return (
    <Card withBorder padding="sm">
      <Group justify="space-between" wrap="nowrap" align="flex-start">
        <Stack gap={4} style={{ minWidth: 0, flex: 1 }}>
          {showAlbumLink ? (
            <Anchor
              fw={600}
              truncate
              renderRoot={(props) => (
                <Link to="/album/$albumId" params={{ albumId: job.albumId }} {...props} />
              )}
            >
              {job.title}
            </Anchor>
          ) : (
            <Text fw={600} truncate>
              {job.title}
            </Text>
          )}
          <Group gap="xs">
            <Badge variant="light" color={STATUS_COLORS[job.status]}>
              {job.status}
            </Badge>
            <Badge variant="default">{job.preset.label}</Badge>
            <Text size="sm" c="dimmed">
              {job.kind === 'album' && `${job.filesDone}/${job.filesTotal} files`}
              {job.outputSize !== null && ` ${formatBytes(job.outputSize)}`}
            </Text>
          </Group>
          {job.error && (
            <Text size="sm" c="red">
              {job.error}
            </Text>
          )}
        </Stack>

        <Group gap={4} wrap="nowrap">
          {job.downloadUrl && (
            <Tooltip label="Download">
              <ActionIcon
                component="a"
                href={job.downloadUrl}
                download
                variant="light"
                aria-label={`Download ${job.title}`}
              >
                <IconDownload size={18} />
              </ActionIcon>
            </Tooltip>
          )}
          <Tooltip label={active ? 'Cancel' : 'Dismiss'}>
            <ActionIcon
              variant="subtle"
              color={active ? 'red' : 'gray'}
              loading={remove.isPending}
              onClick={() => remove.mutate(job)}
              aria-label={active ? `Cancel ${job.title}` : `Dismiss ${job.title}`}
            >
              {active ? <IconPlayerStop size={18} /> : <IconX size={18} />}
            </ActionIcon>
          </Tooltip>
        </Group>
      </Group>

      {active && (
        <Progress.Root size="lg" mt="sm" aria-label={`${job.title} progress`}>
          <Progress.Section value={percent} animated={job.status === 'running'} striped>
            <Progress.Label>{percent}%</Progress.Label>
          </Progress.Section>
        </Progress.Root>
      )}
    </Card>
  );
}
