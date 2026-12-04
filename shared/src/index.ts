export interface HealthResponse {
  status: 'ok';
}

export interface SystemInfo {
  version: string;
  ffmpeg: { available: boolean; version: string | null };
  lidarr: { configured: boolean; url: string | null };
  cacheTtlHours: number;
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
