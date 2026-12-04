import { Stack, Text, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { JobCard } from '../components/JobCard';
import { PageLoader, QueryError } from '../components/QueryState';
import { jobsQuery } from '../jobs';

export function ActivityPage() {
  const { data: jobs, error, isPending } = useQuery(jobsQuery);

  if (isPending) return <PageLoader />;
  if (error) return <QueryError error={error} title="Unable to load jobs" />;

  return (
    <Stack>
      <Title order={2}>Activity</Title>
      {jobs.length === 0 ? (
        <Text c="dimmed">No conversions yet. Start one from an album page.</Text>
      ) : (
        jobs.map((job) => <JobCard key={job.id} job={job} showAlbumLink />)
      )}
    </Stack>
  );
}
