import { AppShell, Burger, Group, NavLink, Title } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { IconActivity, IconDisc, IconServer, IconSettings } from '@tabler/icons-react';
import { Link, Outlet, useRouterState } from '@tanstack/react-router';

export function App() {
  const [opened, { toggle, close }] = useDisclosure();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const onSystem = pathname.startsWith('/system');

  return (
    <AppShell
      header={{ height: 56 }}
      navbar={{ width: 220, breakpoint: 'sm', collapsed: { mobile: !opened } }}
      padding="lg"
    >
      <AppShell.Header>
        <Group h="100%" px="md">
          <Burger
            opened={opened}
            onClick={toggle}
            hiddenFrom="sm"
            size="sm"
            aria-label="Toggle navigation"
          />
          <IconDisc size={24} />
          <Title order={3}>MusicMash</Title>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar p="xs">
        <NavLink
          label="Library"
          leftSection={<IconDisc size={18} />}
          active={!onSystem}
          onClick={close}
          renderRoot={(props) => <Link to="/" {...props} />}
        />
        <NavLink label="Activity" leftSection={<IconActivity size={18} />} disabled />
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
    </AppShell>
  );
}
