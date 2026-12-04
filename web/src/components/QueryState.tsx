import { Alert, Center, Loader } from '@mantine/core';
import { IconAlertCircle } from '@tabler/icons-react';

export function PageLoader() {
  return (
    <Center py="xl">
      <Loader />
    </Center>
  );
}

export function QueryError({
  error,
  title = 'Something went wrong',
}: {
  error: Error;
  title?: string;
}) {
  return (
    <Alert color="red" icon={<IconAlertCircle />} title={title}>
      {error.message}
    </Alert>
  );
}
