import { AppShell, Badge, Burger, Group, NavLink, Title } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { IconActivity, IconDisc, IconServer, IconSettings } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { PlayerBar } from './components/PlayerBar';
import { SearchBox } from './components/SearchBox';
import { isActive, jobsQuery, useJobEvents } from './jobs';
import { usePlayer } from './player';

export function App() {
  const [opened, { toggle, close }] = useDisclosure();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const onSystem = pathname.startsWith('/system');
  const onActivity = pathname.startsWith('/activity');
  useJobEvents();
  const { data: jobs = [] } = useQuery(jobsQuery);
  const activeJobs = jobs.filter(isActive).length;
  const playerOpen = usePlayer((state) => state.index >= 0);

  return (
    <AppShell
      header={{ height: 56 }}
      navbar={{ width: 220, breakpoint: 'sm', collapsed: { mobile: !opened } }}
      footer={{ height: 76, collapsed: !playerOpen }}
      padding="lg"
    >
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group gap="sm" wrap="nowrap">
            <Burger
              opened={opened}
              onClick={toggle}
              hiddenFrom="sm"
              size="sm"
              aria-label="Toggle navigation"
            />
            <IconDisc size={24} />
            <Title order={3} visibleFrom="xs">
              MusicMash
            </Title>
          </Group>
          <SearchBox />
        </Group>
      </AppShell.Header>

      <AppShell.Navbar p="xs">
        <NavLink
          label="Library"
          leftSection={<IconDisc size={18} />}
          active={!onSystem && !onActivity}
          onClick={close}
          renderRoot={(props) => <Link to="/" {...props} />}
        />
        <NavLink
          label="Activity"
          leftSection={<IconActivity size={18} />}
          rightSection={
            activeJobs > 0 && (
              <Badge size="sm" circle>
                {activeJobs}
              </Badge>
            )
          }
          active={onActivity}
          onClick={close}
          renderRoot={(props) => <Link to="/activity" {...props} />}
        />
        <NavLink label="Settings" leftSection={<IconSettings size={18} />} disabled />
        <NavLink
          label="System"
          leftSection={<IconServer size={18} />}
          active={onSystem}
          onClick={close}
          renderRoot={(props) => <Link to="/system" {...props} />}
        />
      </AppShell.Navbar>

      <AppShell.Main>
        <Outlet />
      </AppShell.Main>

      <AppShell.Footer>
        <PlayerBar />
      </AppShell.Footer>
    </AppShell>
  );
}
