import { useEffect, useState } from 'react';
import {
  ActionIcon,
  Anchor,
  Badge,
  Box,
  Group,
  Loader,
  Slider,
  Stack,
  Switch,
  Text,
  Tooltip,
} from '@mantine/core';
import {
  IconPlayerPauseFilled,
  IconPlayerPlayFilled,
  IconPlayerSkipBackFilled,
  IconPlayerSkipForwardFilled,
  IconVolume,
  IconVolume3,
  IconX,
} from '@tabler/icons-react';
import { Link } from '@tanstack/react-router';
import { formatDuration } from '../format';
import { player, usePlayer } from '../player';
import { Artwork } from './Artwork';

const INTERACTIVE = 'input, textarea, select, button, a, [contenteditable="true"], [role="slider"]';

export function PlayerBar() {
  const state = usePlayer((s) => s);
  const item = state.queue[state.index];
  const [dragging, setDragging] = useState<number | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.repeat || player.state.index < 0) return;
      if (event.target instanceof Element && event.target.closest(INTERACTIVE)) return;
      event.preventDefault();
      player.toggle();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!item) return null;

  const position = dragging ?? state.currentTime;
  const sourceLabel = state.source === 'original' ? item.extension.toUpperCase() : 'MP3 320';

  return (
    <Group h="100%" px="md" gap="md" wrap="nowrap" justify="space-between">
      <Group gap="sm" wrap="nowrap" style={{ minWidth: 0, flex: '1 1 0' }}>
        <Box w={48} style={{ flexShrink: 0 }}>
          <Artwork src={item.coverUrl} alt={item.album} kind="album" />
        </Box>
        <Stack gap={0} style={{ minWidth: 0 }}>
          <Text size="sm" fw={600} truncate>
            {item.title}
          </Text>
          <Anchor
            size="xs"
            c="dimmed"
            truncate
            renderRoot={(props) => (
              <Link to="/album/$albumId" params={{ albumId: item.albumId }} {...props} />
            )}
          >
            {item.artist} · {item.album}
          </Anchor>
          {state.error && (
            <Text size="xs" c="red" truncate>
              {state.error}
            </Text>
          )}
        </Stack>
      </Group>

      <Stack gap={2} align="center" style={{ flex: '2 1 0', maxWidth: 560 }}>
        <Group gap="xs" wrap="nowrap">
          <ActionIcon
            variant="subtle"
            color="gray"
            onClick={() => player.previous()}
            aria-label="Previous track"
          >
            <IconPlayerSkipBackFilled size={18} />
          </ActionIcon>
          <ActionIcon
            size="lg"
            radius="xl"
            onClick={() => player.toggle()}
            aria-label={state.playing ? 'Pause' : 'Play'}
          >
            {state.loading ? (
              <Loader size={18} color="white" />
            ) : state.playing ? (
              <IconPlayerPauseFilled size={18} />
            ) : (
              <IconPlayerPlayFilled size={18} />
            )}
          </ActionIcon>
          <ActionIcon
            variant="subtle"
            color="gray"
            onClick={() => player.next()}
            disabled={state.index >= state.queue.length - 1}
            aria-label="Next track"
          >
            <IconPlayerSkipForwardFilled size={18} />
          </ActionIcon>
        </Group>
        <Group gap="xs" wrap="nowrap" w="100%" visibleFrom="xs">
          <Text size="xs" c="dimmed" w={40} ta="right">
            {formatDuration(position * 1000)}
          </Text>
          <Slider
            style={{ flex: 1 }}
            size="sm"
            min={0}
            max={Math.max(state.duration, 1)}
            step={1}
            value={Math.min(position, state.duration)}
            onChange={setDragging}
            onChangeEnd={(value) => {
              player.seek(value);
              setDragging(null);
            }}
            label={(value) => formatDuration(value * 1000)}
            aria-label="Seek"
          />
          <Text size="xs" c="dimmed" w={40}>
            {formatDuration(state.duration * 1000)}
          </Text>
        </Group>
      </Stack>

      <Group gap="sm" wrap="nowrap" justify="flex-end" style={{ flex: '1 1 0' }}>
        <Tooltip label={state.source === 'original' ? 'Original file' : 'Converted for playback'}>
          <Badge variant="light" color={state.source === 'original' ? 'teal' : 'gray'}>
            {sourceLabel}
          </Badge>
        </Tooltip>
        <Tooltip label="Always stream MP3 320 to save bandwidth">
          <Switch
            size="xs"
            label="Data saver"
            checked={state.dataSaver}
            onChange={(event) => player.setDataSaver(event.currentTarget.checked)}
            visibleFrom="md"
          />
        </Tooltip>
        <Group gap={4} wrap="nowrap" visibleFrom="sm">
          <ActionIcon
            variant="subtle"
            color="gray"
            onClick={() => player.setVolume(state.volume > 0 ? 0 : 1)}
            aria-label={state.volume > 0 ? 'Mute' : 'Unmute'}
          >
            {state.volume > 0 ? <IconVolume size={18} /> : <IconVolume3 size={18} />}
          </ActionIcon>
          <Slider
            w={90}
            size="sm"
            min={0}
            max={1}
            step={0.01}
            value={state.volume}
            onChange={(value) => player.setVolume(value)}
            label={(value) => `${Math.round(value * 100)}%`}
            aria-label="Volume"
          />
        </Group>
        <Tooltip label="Close player">
          <ActionIcon
            variant="subtle"
            color="gray"
            onClick={() => player.stop()}
            aria-label="Close player"
          >
            <IconX size={18} />
          </ActionIcon>
        </Tooltip>
      </Group>
    </Group>
  );
}
