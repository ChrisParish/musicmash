import { useSyncExternalStore } from 'react';
import type { TrackSearchHit } from '@musicmash/shared';

export interface QueueItem {
  fileId: number;
  title: string;
  artist: string;
  album: string;
  albumId: number;
  coverUrl: string | null;
  durationMs: number;
  extension: string;
  codec: string | null;
}

/** Queue items for the playable tracks in search results. */
export function queueFromSearch(tracks: TrackSearchHit[]): QueueItem[] {
  return tracks.flatMap((track) =>
    track.file
      ? [
          {
            fileId: track.file.id,
            title: track.title,
            artist: track.credit,
            album: track.albumTitle,
            albumId: track.albumId,
            coverUrl: track.coverUrl,
            durationMs: track.duration,
            extension: track.file.extension,
            codec: track.file.codec,
          },
        ]
      : [],
  );
}

export type PlaybackSource = 'original' | 'mp3';

export interface PlayerState {
  queue: QueueItem[];
  /** -1 when nothing is loaded. */
  index: number;
  playing: boolean;
  loading: boolean;
  /** Seconds. */
  currentTime: number;
  /** Seconds. */
  duration: number;
  source: PlaybackSource | null;
  volume: number;
  dataSaver: boolean;
  error: string | null;
}

const VOLUME_KEY = 'musicmash.volume';
const DATA_SAVER_KEY = 'musicmash.dataSaver';

function originalMimeType({ extension, codec }: QueueItem): string | null {
  const lowerCodec = codec?.toLowerCase() ?? '';
  switch (extension) {
    case 'flac':
      return 'audio/flac';
    case 'mp3':
      return 'audio/mpeg';
    case 'm4a':
    case 'm4b':
    case 'mp4':
      return lowerCodec.includes('alac') ? 'audio/mp4; codecs="alac"' : 'audio/mp4';
    case 'ogg':
    case 'oga':
      return lowerCodec.includes('opus')
        ? 'audio/ogg; codecs="opus"'
        : 'audio/ogg; codecs="vorbis"';
    case 'opus':
      return 'audio/ogg; codecs="opus"';
    case 'wav':
      return 'audio/wav';
    case 'aif':
    case 'aiff':
      return 'audio/aiff';
    default:
      return null;
  }
}

const streamUrl = (item: QueueItem, source: PlaybackSource) =>
  source === 'original'
    ? `/api/stream/track/${item.fileId}`
    : `/api/stream/track/${item.fileId}/mp3`;

function readNumber(key: string, fallback: number) {
  const value = Number(localStorage.getItem(key));
  return localStorage.getItem(key) !== null && Number.isFinite(value) ? value : fallback;
}

class Player {
  readonly #audio = new Audio();
  readonly #listeners = new Set<() => void>();
  #pendingSeek = 0;
  #state: PlayerState = {
    queue: [],
    index: -1,
    playing: false,
    loading: false,
    currentTime: 0,
    duration: 0,
    source: null,
    volume: Math.min(Math.max(readNumber(VOLUME_KEY, 1), 0), 1),
    dataSaver: localStorage.getItem(DATA_SAVER_KEY) === 'true',
    error: null,
  };

  constructor() {
    const audio = this.#audio;
    audio.preload = 'auto';
    audio.volume = this.#state.volume;

    audio.addEventListener('loadedmetadata', () => {
      if (this.#pendingSeek > 0) audio.currentTime = this.#pendingSeek;
      this.#pendingSeek = 0;
      this.#set({ duration: this.#duration() });
    });
    audio.addEventListener('durationchange', () => this.#set({ duration: this.#duration() }));
    audio.addEventListener('timeupdate', () => {
      this.#set({ currentTime: audio.currentTime });
      this.#updatePositionState();
    });
    audio.addEventListener('playing', () => this.#set({ playing: true, loading: false }));
    audio.addEventListener('pause', () => this.#set({ playing: false }));
    audio.addEventListener('waiting', () => this.#set({ loading: true }));
    audio.addEventListener('canplay', () => this.#set({ loading: false }));
    audio.addEventListener('ended', () => {
      if (this.#state.index < this.#state.queue.length - 1) this.next();
      else this.#set({ playing: false, currentTime: 0 });
    });
    audio.addEventListener('error', () => {
      // Some browsers claim support but still fail, so fall back to MP3 before giving up.
      if (this.#state.source === 'original') {
        this.#load(this.#state.index, { source: 'mp3', position: audio.currentTime });
      } else if (this.#state.index >= 0) {
        this.#set({ playing: false, loading: false, error: 'This track could not be played' });
      }
    });

    if ('mediaSession' in navigator) {
      const session = navigator.mediaSession;
      session.setActionHandler('play', () => this.play());
      session.setActionHandler('pause', () => this.pause());
      session.setActionHandler('previoustrack', () => this.previous());
      session.setActionHandler('nexttrack', () => this.next());
      session.setActionHandler('seekto', (details) => {
        if (details.seekTime !== undefined) this.seek(details.seekTime);
      });
    }
  }

  get state() {
    return this.#state;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  playQueue(queue: QueueItem[], index = 0) {
    if (queue.length === 0) return;
    this.#set({ queue });
    this.#load(Math.min(Math.max(index, 0), queue.length - 1));
  }

  play() {
    if (this.#state.index < 0) return;
    void this.#audio.play().catch(() => undefined);
  }

  pause() {
    this.#audio.pause();
  }

  toggle() {
    if (this.#audio.paused) this.play();
    else this.pause();
  }

  next() {
    if (this.#state.index < this.#state.queue.length - 1) this.#load(this.#state.index + 1);
  }

  /** Restarts the track when more than 3 seconds in, otherwise goes back one. */
  previous() {
    if (this.#audio.currentTime > 3 || this.#state.index === 0) this.seek(0);
    else if (this.#state.index > 0) this.#load(this.#state.index - 1);
  }

  seek(seconds: number) {
    this.#audio.currentTime = Math.max(0, seconds);
    this.#set({ currentTime: this.#audio.currentTime });
  }

  setVolume(volume: number) {
    this.#audio.volume = volume;
    localStorage.setItem(VOLUME_KEY, String(volume));
    this.#set({ volume });
  }

  setDataSaver(dataSaver: boolean) {
    localStorage.setItem(DATA_SAVER_KEY, String(dataSaver));
    this.#set({ dataSaver });
    if (this.#state.index >= 0) {
      const wasPlaying = !this.#audio.paused;
      this.#load(this.#state.index, { position: this.#audio.currentTime, autoplay: wasPlaying });
    }
  }

  stop() {
    this.#audio.pause();
    this.#audio.removeAttribute('src');
    this.#audio.load();
    this.#set({ queue: [], index: -1, playing: false, currentTime: 0, duration: 0, source: null });
    if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
  }

  #canPlayOriginal(item: QueueItem) {
    const mime = originalMimeType(item);
    return mime !== null && this.#audio.canPlayType(mime) !== '';
  }

  #sourceFor(item: QueueItem): PlaybackSource {
    return !this.#state.dataSaver && this.#canPlayOriginal(item) ? 'original' : 'mp3';
  }

  #load(
    index: number,
    {
      source,
      position = 0,
      autoplay = true,
    }: { source?: PlaybackSource; position?: number; autoplay?: boolean } = {},
  ) {
    const item = this.#state.queue[index];
    if (!item) return;
    const chosen = source ?? this.#sourceFor(item);
    this.#pendingSeek = position;
    this.#audio.src = streamUrl(item, chosen);
    this.#set({
      index,
      source: chosen,
      currentTime: position,
      duration: item.durationMs / 1000,
      loading: true,
      error: null,
    });
    if (autoplay) this.play();
    this.#updateMetadata(item);
    this.#prefetch(index + 1);
  }

  /** Starts the MP3 encode for the next track early, so it is cached when needed. */
  #prefetch(index: number) {
    const item = this.#state.queue[index];
    if (item && this.#sourceFor(item) === 'mp3') {
      void fetch(streamUrl(item, 'mp3'), { method: 'HEAD' }).catch(() => undefined);
    }
  }

  #duration() {
    const { duration } = this.#audio;
    const item = this.#state.queue[this.#state.index];
    return Number.isFinite(duration) ? duration : (item?.durationMs ?? 0) / 1000;
  }

  #updateMetadata(item: QueueItem) {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: item.title,
      artist: item.artist,
      album: item.album,
      artwork: item.coverUrl ? [{ src: new URL(item.coverUrl, location.href).href }] : [],
    });
  }

  #updatePositionState() {
    const { duration, currentTime, playbackRate } = this.#audio;
    if (!('mediaSession' in navigator) || !Number.isFinite(duration)) return;
    try {
      navigator.mediaSession.setPositionState({
        duration,
        position: Math.min(currentTime, duration),
        playbackRate,
      });
    } catch {
      // Ignored: some browsers reject transient states while seeking.
    }
  }

  #set(patch: Partial<PlayerState>) {
    this.#state = { ...this.#state, ...patch };
    this.#listeners.forEach((listener) => listener());
  }
}

export const player = new Player();

/** Subscribes to player state; selectors must return stable values (primitives or state fields). */
export function usePlayer<T>(selector: (state: PlayerState) => T): T {
  return useSyncExternalStore(player.subscribe, () => selector(player.state));
}
