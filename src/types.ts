export type VocalRangePreset = {
  id: string;
  label: string;
  low: number;
  high: number;
  spotlight: string;
};

export type Player = {
  id: string;
  name: string;
  rangeId: string;
  score: number;
};

export type LyricCue = {
  time: number;
  text: string;
};

export type SynthNote = {
  time: number;
  duration: number;
  note: number;
  velocity?: number;
};

export type SynthChord = {
  time: number;
  duration: number;
  notes: number[];
  velocity?: number;
};

export type SongBase = {
  id: string;
  title: string;
  artist: string;
  category: string;
  year: number;
  description: string;
  difficulty: 'Easy' | 'Medium' | 'Spicy';
  energy: number;
  hint: string;
  melodyRange: [number, number];
};

export type SynthSong = SongBase & {
  kind: 'synth';
  bpm: number;
  beatsPerBar: number;
  lead: SynthNote[];
  bass: SynthNote[];
  chords: SynthChord[];
  lyrics: LyricCue[];
};

export type AudioSong = SongBase & {
  kind: 'audio';
  duration: number;
  audioUrl: string;
  backingVocalUrl?: string;
  youtubeUrl?: string;
  lyrics: LyricCue[];
};

export type Song = SynthSong | AudioSong;

export type SongPack = {
  name: string;
  sourceUrl?: string;
  updatedAt?: string;
  songs: Song[];
};

export type RoundResult = {
  singerId: string;
  songId: string;
  crowdPoints: number;
  guessPoints: number;
};

export type ActiveRound = {
  player: Player;
  song: Song;
  transpose: number;
  duration: number;
  index: number;
};
