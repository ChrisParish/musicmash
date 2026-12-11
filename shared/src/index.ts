export interface HealthResponse {
  status: 'ok';
}

export interface SystemInfo {
  version: string;
  ffmpeg: { available: boolean; version: string | null };
  lidarr: { configured: boolean; url: string | null };
  cacheTtlHours: number;
  transcodeConcurrency: number;
}

export interface ApiError {
  error: string;
}

export interface ArtistSummary {
  id: number;
  name: string;
  sortName: string;
  genres: string[];
  albumCount: number;
  trackCount: number;
  trackFileCount: number;
  sizeOnDisk: number;
  posterUrl: string | null;
}

export interface ArtistDetail extends ArtistSummary {
  overview: string;
  disambiguation: string;
  fanartUrl: string | null;
  albums: AlbumSummary[];
}

export interface AlbumSummary {
  id: number;
  artistId: number;
  title: string;
  disambiguation: string;
  releaseDate: string | null;
  albumType: string;
  secondaryTypes: string[];
  trackCount: number;
  trackFileCount: number;
  sizeOnDisk: number;
  coverUrl: string | null;
}

export interface AlbumDetail extends AlbumSummary {
  artistName: string;
  overview: string;
  genres: string[];
  /** Milliseconds. */
  duration: number;
  media: AlbumMedium[];
  tracks: AlbumTrack[];
}

export interface AlbumMedium {
  number: number;
  name: string;
  format: string;
}

export interface AlbumTrack {
  id: number;
  title: string;
  trackNumber: string;
  absoluteTrackNumber: number;
  mediumNumber: number;
  /** Milliseconds. */
  duration: number;
  explicit: boolean;
  file: TrackFileInfo | null;
}

export interface TrackFileInfo {
  id: number;
  size: number;
  extension: string;
  quality: string;
  codec: string | null;
  bitrate: string | null;
  sampleRate: string | null;
  bitDepth: string | null;
  channels: number | null;
}

export interface CreditedArtist {
  /** Name as credited on the track. */
  name: string;
  /** Text after the name, such as " feat. " or ", "; empty for the last artist. */
  joinPhrase: string;
  /** MusicBrainz artist ID, when known. */
  mbid: string | null;
  /** Lidarr artist ID when the artist is in the library. */
  artistId: number | null;
}

export type CreditSource = 'musicbrainz' | 'tags' | 'lidarr';

export interface TrackCredit {
  /** The credit as printed, such as "The Pogues feat. Kirsty MacColl". */
  credit: string;
  artists: CreditedArtist[];
  source: CreditSource;
}

export interface AlbumCredits {
  /** Keyed by Lidarr track ID. */
  tracks: Record<number, TrackCredit>;
}

export interface AlbumSearchHit extends AlbumSummary {
  artistName: string;
}

export interface TrackSearchHit {
  id: number;
  title: string;
  /** Track credit when known (e.g. from MusicBrainz), otherwise the album artist. */
  credit: string;
  albumId: number;
  albumTitle: string;
  albumArtist: string;
  coverUrl: string | null;
  /** Milliseconds. */
  duration: number;
  file: TrackFileInfo | null;
}

export interface SearchResults {
  artists: ArtistSummary[];
  albums: AlbumSearchHit[];
  tracks: TrackSearchHit[];
  /** Matches per type before the limit was applied. */
  totals: { artists: number; albums: number; tracks: number };
}

export interface TranscodePreset {
  id: string;
  /** Format family used to group presets, such as "MP3" or "FLAC". */
  group: string;
  label: string;
  extension: string;
  lossless: boolean;
}

export type JobKind = 'track' | 'album';
export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface CreateJobRequest {
  kind: JobKind;
  /** Track file ID for track jobs, album ID for album jobs. */
  id: number;
  preset: string;
}

export interface JobInfo {
  id: string;
  kind: JobKind;
  albumId: number;
  title: string;
  preset: TranscodePreset;
  status: JobStatus;
  /** 0 to 1. */
  progress: number;
  filesDone: number;
  filesTotal: number;
  outputSize: number | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  downloadUrl: string | null;
}
