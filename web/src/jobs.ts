import { useEffect } from 'react';
import { queryOptions, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { CreateJobRequest, JobInfo, TranscodePreset } from '@musicmash/shared';
import { getJson, sendJson } from './api';

export const presetsQuery = queryOptions({
  queryKey: ['presets'],
  queryFn: () => getJson<TranscodePreset[]>('/api/presets'),
  staleTime: Infinity,
});

// Kept current by the event stream, so it never needs refetching.
export const jobsQuery = queryOptions({
  queryKey: ['jobs'],
  queryFn: () => getJson<JobInfo[]>('/api/jobs'),
  staleTime: Infinity,
});

export const isActive = (job: JobInfo) => job.status === 'queued' || job.status === 'running';

/** Jobs started from this tab, downloaded automatically when they finish. */
const autoDownload = new Set<string>();

function startDownload(url: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = '';
  document.body.append(link);
  link.click();
  link.remove();
}

function upsert(queryClient: QueryClient, job: JobInfo) {
  queryClient.setQueryData<JobInfo[]>(jobsQuery.queryKey, (jobs = []) =>
    jobs.some((existing) => existing.id === job.id)
      ? jobs.map((existing) => (existing.id === job.id ? job : existing))
      : [job, ...jobs],
  );
  if (job.status === 'done' && job.downloadUrl && autoDownload.delete(job.id)) {
    startDownload(job.downloadUrl);
  }
}

/** Mirrors server-side jobs into the query cache. Mount once. */
export function useJobEvents() {
  const queryClient = useQueryClient();

  useEffect(() => {
    const source = new EventSource('/api/jobs/events');
    source.addEventListener('snapshot', (event) => {
      const jobs = JSON.parse(event.data) as JobInfo[];
      queryClient.setQueryData(jobsQuery.queryKey, jobs);
      jobs.forEach((job) => upsert(queryClient, job));
    });
    source.addEventListener('update', (event) => {
      upsert(queryClient, JSON.parse(event.data) as JobInfo);
    });
    source.addEventListener('remove', (event) => {
      const id = JSON.parse(event.data) as string;
      queryClient.setQueryData<JobInfo[]>(jobsQuery.queryKey, (jobs = []) =>
        jobs.filter((job) => job.id !== id),
      );
    });
    return () => source.close();
  }, [queryClient]);
}

export function useCreateJob() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: CreateJobRequest) => sendJson<JobInfo>('POST', '/api/jobs', request),
    onSuccess: (job) => {
      // The event stream may already have delivered a newer state than this response.
      const latest = queryClient
        .getQueryData<JobInfo[]>(jobsQuery.queryKey)
        ?.find((existing) => existing.id === job.id);
      autoDownload.add(job.id);
      upsert(queryClient, latest ?? job);
    },
  });
}

/** Cancels an active job or dismisses a finished one. */
export function useDeleteJob() {
  return useMutation({
    mutationFn: (job: JobInfo) => {
      autoDownload.delete(job.id);
      return sendJson<void>('DELETE', `/api/jobs/${job.id}`);
    },
  });
}
