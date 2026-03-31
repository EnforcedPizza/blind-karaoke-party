import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import * as Tone from 'tone';
import { createPitchTracker, midiToNoteName, type PitchSample } from './audio/pitchDetection';
import { demoSongs, vocalRanges } from './data/demoSongs';
import type {
  ActiveRound,
  AudioSong,
  LyricCue,
  Player,
  RoundResult,
  Song,
  SongPack,
  SynthSong,
  VocalRangePreset,
} from './types';

const STORAGE_KEY = 'blind-karaoke-party-setup-v1';

type GamePhase = 'setup' | 'round-intro' | 'singing' | 'judging' | 'results';

type StoredSetup = {
  players: Player[];
  selectedCategories: string[];
  roundCount: number;
  selectedYear: number | 'all';
  lyricOffsetMs: number;
  backingVocalsEnabled: boolean;
  remoteFeedUrls: string[];
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const createId = () => Math.random().toString(36).slice(2, 10);

const shuffle = <T,>(items: T[]) => {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[swapIndex]] = [copy[swapIndex], copy[index]];
  }
  return copy;
};

const midiToName = (midi: number) => {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const octave = Math.floor(midi / 12) - 1;
  return `${names[((midi % 12) + 12) % 12]}${octave}`;
};

const getRangeById = (rangeId: string) =>
  vocalRanges.find((range) => range.id === rangeId) ?? vocalRanges[1];

const getSuggestedRangeFromSpan = (lowestMidi: number, highestMidi: number) => {
  const center = (lowestMidi + highestMidi) / 2;

  return vocalRanges.reduce((best, range) => {
    const overlap = Math.min(highestMidi, range.high) - Math.max(lowestMidi, range.low);
    const centerDistance = Math.abs(center - (range.low + range.high) / 2);
    const bestOverlap = Math.min(highestMidi, best.high) - Math.max(lowestMidi, best.low);
    const bestCenterDistance = Math.abs(center - (best.low + best.high) / 2);

    if (overlap > bestOverlap) {
      return range;
    }

    if (overlap === bestOverlap && centerDistance < bestCenterDistance) {
      return range;
    }

    return best;
  }, vocalRanges[0]);
};

const getCueSeconds = (song: Song, cue: LyricCue) =>
  song.kind === 'synth' ? cue.time * (60 / song.bpm) : cue.time;

const getSongDurationSeconds = (song: Song) => {
  if (song.kind === 'audio') {
    return song.duration;
  }

  const secondsPerBeat = 60 / song.bpm;
  const leadEnd = song.lead.reduce((max, item) => Math.max(max, item.time + item.duration), 0);
  const bassEnd = song.bass.reduce((max, item) => Math.max(max, item.time + item.duration), 0);
  const chordEnd = song.chords.reduce((max, item) => Math.max(max, item.time + item.duration), 0);
  const lyricEnd = song.lyrics.reduce((max, item) => Math.max(max, item.time + 4), 0);

  return Math.max(leadEnd, bassEnd, chordEnd, lyricEnd) * secondsPerBeat + 1.5;
};

const getBestTranspose = (song: Song, range: VocalRangePreset) => {
  const [songLow, songHigh] = song.melodyRange;
  const songCenter = (songLow + songHigh) / 2;
  const rangeCenter = (range.low + range.high) / 2;
  let bestShift = 0;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let shift = -8; shift <= 8; shift += 1) {
    const shiftedLow = songLow + shift;
    const shiftedHigh = songHigh + shift;
    const overflow = Math.max(0, range.low - shiftedLow) + Math.max(0, shiftedHigh - range.high);
    const centerPenalty = Math.abs(songCenter + shift - rangeCenter) * 0.4;
    const score = overflow * 4 + centerPenalty + Math.abs(shift) * 0.1;

    if (score < bestScore) {
      bestScore = score;
      bestShift = shift;
    }
  }

  return bestShift;
};

const findActiveLyricIndex = (song: Song, currentSeconds: number) => {
  let active = 0;

  song.lyrics.forEach((cue, index) => {
    if (currentSeconds >= getCueSeconds(song, cue)) {
      active = index;
    }
  });

  return active;
};

const summarizeTranspose = (semitones: number) => {
  if (semitones === 0) {
    return 'Original key';
  }

  const direction = semitones > 0 ? 'Up' : 'Down';
  return `${direction} ${Math.abs(semitones)} semitone${Math.abs(semitones) === 1 ? '' : 's'}`;
};

const validateSong = (candidate: unknown): Song => {
  if (!candidate || typeof candidate !== 'object') {
    throw new Error('Each song must be an object.');
  }

  const song = candidate as Partial<Song>;

  if (typeof song.id !== 'string' || typeof song.title !== 'string') {
    throw new Error('Each song needs at least an id and title.');
  }

  if (
    typeof song.artist !== 'string' ||
    typeof song.category !== 'string' ||
    typeof song.description !== 'string' ||
    typeof song.hint !== 'string' ||
    !Array.isArray(song.melodyRange) ||
    song.melodyRange.length !== 2
  ) {
    throw new Error(`Song "${song.title}" is missing required metadata.`);
  }

  if (song.kind === 'audio') {
    if (
      typeof song.duration !== 'number' ||
      typeof song.audioUrl !== 'string' ||
      !Array.isArray(song.lyrics)
    ) {
      throw new Error(`Audio song "${song.title}" is missing audio settings.`);
    }

    return {
      kind: 'audio',
      id: song.id,
      title: song.title,
      artist: song.artist,
      category: song.category,
      year: typeof song.year === 'number' ? song.year : new Date().getFullYear(),
      description: song.description,
      difficulty: song.difficulty ?? 'Medium',
      energy: typeof song.energy === 'number' ? song.energy : 3,
      hint: song.hint,
      melodyRange: [Number(song.melodyRange[0]), Number(song.melodyRange[1])],
      duration: song.duration,
      audioUrl: song.audioUrl,
      backingVocalUrl: typeof song.backingVocalUrl === 'string' ? song.backingVocalUrl : undefined,
      youtubeUrl: typeof song.youtubeUrl === 'string' ? song.youtubeUrl : undefined,
      lyrics: song.lyrics as LyricCue[],
    } satisfies AudioSong;
  }

  if (
    song.kind !== 'synth' ||
    typeof song.bpm !== 'number' ||
    typeof song.beatsPerBar !== 'number' ||
    !Array.isArray(song.lead) ||
    !Array.isArray(song.bass) ||
    !Array.isArray(song.chords) ||
    !Array.isArray(song.lyrics)
  ) {
    throw new Error(`Synth song "${song.title}" is missing note or lyric data.`);
  }

  return {
    kind: 'synth',
    id: song.id,
    title: song.title,
    artist: song.artist,
    category: song.category,
    year: typeof song.year === 'number' ? song.year : new Date().getFullYear(),
    description: song.description,
    difficulty: song.difficulty ?? 'Medium',
    energy: typeof song.energy === 'number' ? song.energy : 3,
    hint: song.hint,
    melodyRange: [Number(song.melodyRange[0]), Number(song.melodyRange[1])],
    bpm: song.bpm,
    beatsPerBar: song.beatsPerBar,
    lead: song.lead,
    bass: song.bass,
    chords: song.chords,
    lyrics: song.lyrics,
  } satisfies SynthSong;
};

const validatePack = (candidate: unknown): SongPack => {
  if (!candidate || typeof candidate !== 'object') {
    throw new Error('Song pack file is not valid JSON.');
  }

  const pack = candidate as Partial<SongPack>;

  if (typeof pack.name !== 'string' || !Array.isArray(pack.songs)) {
    throw new Error('Song pack needs a "name" and a "songs" array.');
  }

  return {
    name: pack.name,
    sourceUrl: typeof pack.sourceUrl === 'string' ? pack.sourceUrl : undefined,
    updatedAt: typeof pack.updatedAt === 'string' ? pack.updatedAt : undefined,
    songs: pack.songs.map(validateSong),
  };
};

function App() {
  const storedSetup = useMemo<StoredSetup | null>(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      return raw ? (JSON.parse(raw) as StoredSetup) : null;
    } catch {
      return null;
    }
  }, []);

  const [players, setPlayers] = useState<Player[]>(
    storedSetup?.players?.length
      ? storedSetup.players
      : [
          { id: createId(), name: 'Player 1', rangeId: 'baritone', score: 0 },
          { id: createId(), name: 'Player 2', rangeId: 'alto', score: 0 },
        ],
  );
  const [playerName, setPlayerName] = useState('');
  const [playerRangeId, setPlayerRangeId] = useState(vocalRanges[1].id);
  const [selectedCategories, setSelectedCategories] = useState<string[]>(
    storedSetup?.selectedCategories?.length ? storedSetup.selectedCategories : ['Pop Flash', 'Country Campfire'],
  );
  const [roundCount, setRoundCount] = useState(storedSetup?.roundCount ?? 6);
  const [selectedYear, setSelectedYear] = useState<number | 'all'>(storedSetup?.selectedYear ?? 'all');
  const [importedPacks, setImportedPacks] = useState<SongPack[]>([]);
  const [remoteFeedUrls, setRemoteFeedUrls] = useState<string[]>(storedSetup?.remoteFeedUrls ?? []);
  const [remoteFeedUrl, setRemoteFeedUrl] = useState('');
  const [packMessage, setPackMessage] = useState('Built-in demo pack loaded. Import more packs whenever you want.');
  const [phase, setPhase] = useState<GamePhase>('setup');
  const [rounds, setRounds] = useState<ActiveRound[]>([]);
  const [roundIndex, setRoundIndex] = useState(0);
  const [roundResults, setRoundResults] = useState<RoundResult[]>([]);
  const [currentSeconds, setCurrentSeconds] = useState(0);
  const [playbackReady, setPlaybackReady] = useState(false);
  const [backingVocalsEnabled, setBackingVocalsEnabled] = useState(storedSetup?.backingVocalsEnabled ?? true);
  const [lyricOffsetMs, setLyricOffsetMs] = useState(storedSetup?.lyricOffsetMs ?? 0);
  const [judgeCrowdPoints, setJudgeCrowdPoints] = useState(200);
  const [judgeStylePoints, setJudgeStylePoints] = useState(100);
  const [judgeBraveryPoints, setJudgeBraveryPoints] = useState(50);
  const [errorMessage, setErrorMessage] = useState('');
  const [testerOpen, setTesterOpen] = useState(false);
  const [testerRunning, setTesterRunning] = useState(false);
  const [testerPitch, setTesterPitch] = useState<PitchSample | null>(null);
  const [testerLowMidi, setTesterLowMidi] = useState<number | null>(null);
  const [testerHighMidi, setTesterHighMidi] = useState<number | null>(null);

  const rafRef = useRef<number | undefined>(undefined);
  const audioRefs = useRef<HTMLAudioElement[]>([]);
  const synthRefs = useRef<Tone.ToneAudioNode[]>([]);
  const finishHandledRef = useRef(false);
  const testerCleanupRef = useRef<null | (() => Promise<void>)>(null);

  const library = useMemo(() => {
    const importedSongs = importedPacks.flatMap((pack) => pack.songs);
    return [...demoSongs, ...importedSongs];
  }, [importedPacks]);

  const categories = useMemo(
    () => Array.from(new Set(library.map((song) => song.category))).sort(),
    [library],
  );
  const availableYears = useMemo(
    () => Array.from(new Set(library.map((song) => song.year))).sort((left, right) => right - left),
    [library],
  );

  const currentRound = rounds[roundIndex] ?? null;
  const activeLyricIndex = currentRound ? findActiveLyricIndex(currentRound.song, currentSeconds + lyricOffsetMs / 1000) : 0;

  useEffect(() => {
    const snapshot: StoredSetup = {
      players,
      selectedCategories,
      roundCount,
      selectedYear,
      lyricOffsetMs,
      backingVocalsEnabled,
      remoteFeedUrls,
    };

    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  }, [backingVocalsEnabled, lyricOffsetMs, players, remoteFeedUrls, roundCount, selectedCategories, selectedYear]);

  useEffect(() => {
    return () => {
      stopPlayback();
      if (testerCleanupRef.current) {
        void testerCleanupRef.current();
      }
    };
  }, []);

  useEffect(() => {
    if (!testerOpen && testerRunning) {
      void stopRangeTest();
    }
  }, [testerOpen, testerRunning]);

  const stopAnimationFrame = () => {
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = undefined;
    }
  };

  const resetJudging = () => {
    setJudgeCrowdPoints(200);
    setJudgeStylePoints(100);
    setJudgeBraveryPoints(50);
  };

  const finalizeRoundPlayback = () => {
    if (finishHandledRef.current) {
      return;
    }

    finishHandledRef.current = true;
    stopPlayback();
    setCurrentSeconds(currentRound?.duration ?? 0);
    setPhase('judging');
    resetJudging();
  };

  const stopPlayback = () => {
    stopAnimationFrame();

    audioRefs.current.forEach((audio) => {
      audio.pause();
      audio.src = '';
    });
    audioRefs.current = [];

    Tone.Transport.stop();
    Tone.Transport.cancel();

    synthRefs.current.forEach((node) => node.dispose());
    synthRefs.current = [];
  };

  const runProgressLoop = (duration: number, getter: () => number) => {
    const tick = () => {
      const seconds = getter();
      setCurrentSeconds(seconds);

      if (seconds >= duration) {
        finalizeRoundPlayback();
        return;
      }

      rafRef.current = window.requestAnimationFrame(tick);
    };

    tick();
  };

  const scheduleSynthSong = async (song: SynthSong, transpose: number, duration: number) => {
    await Tone.start();

    const reverb = new Tone.Reverb({ decay: 2.8, wet: 0.22 }).toDestination();
    const limiter = new Tone.Limiter(-3).toDestination();
    const lead = new Tone.Synth({
      oscillator: { type: 'sawtooth' },
      envelope: { attack: 0.02, decay: 0.1, sustain: 0.35, release: 0.25 },
    }).connect(reverb);
    const pad = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'triangle' },
      envelope: { attack: 0.06, decay: 0.15, sustain: 0.55, release: 0.5 },
    }).connect(limiter);
    const bass = new Tone.MonoSynth({
      oscillator: { type: 'square' },
      filter: { Q: 2, type: 'lowpass', rolloff: -24 },
      envelope: { attack: 0.02, decay: 0.2, sustain: 0.3, release: 0.2 },
      filterEnvelope: { attack: 0.02, decay: 0.25, sustain: 0.1, release: 0.2, baseFrequency: 120, octaves: 2 },
    }).connect(limiter);
    const kick = new Tone.MembraneSynth({
      pitchDecay: 0.04,
      octaves: 5,
      envelope: { attack: 0.001, decay: 0.25, sustain: 0.01, release: 0.12 },
    }).connect(limiter);
    const hat = new Tone.MetalSynth({
      envelope: { attack: 0.001, decay: 0.08, release: 0.02 },
      harmonicity: 5.1,
      modulationIndex: 22,
      resonance: 2000,
      octaves: 1.5,
    }).connect(limiter);

    synthRefs.current = [reverb, limiter, lead, pad, bass, kick, hat];

    Tone.Transport.stop();
    Tone.Transport.cancel();
    Tone.Transport.position = 0;
    Tone.Transport.bpm.value = song.bpm;

    const secondsPerBeat = 60 / song.bpm;

    if (backingVocalsEnabled) {
      song.lead.forEach((event) => {
        Tone.Transport.schedule((time) => {
          lead.triggerAttackRelease(
            Tone.Frequency(event.note + transpose, 'midi').toNote(),
            event.duration * secondsPerBeat,
            time,
            event.velocity,
          );
        }, event.time * secondsPerBeat);
      });
    }

    song.bass.forEach((event) => {
      Tone.Transport.schedule((time) => {
        bass.triggerAttackRelease(
          Tone.Frequency(event.note + transpose, 'midi').toNote(),
          event.duration * secondsPerBeat,
          time,
          event.velocity,
        );
      }, event.time * secondsPerBeat);
    });

    song.chords.forEach((event) => {
      Tone.Transport.schedule((time) => {
        pad.triggerAttackRelease(
          event.notes.map((noteValue) => Tone.Frequency(noteValue + transpose, 'midi').toNote()),
          event.duration * secondsPerBeat,
          time,
          event.velocity,
        );
      }, event.time * secondsPerBeat);
    });

    for (let beat = 0; beat < Math.floor(duration / secondsPerBeat); beat += 1) {
      Tone.Transport.schedule((time) => {
        kick.triggerAttackRelease('C1', '8n', time, beat % 4 === 0 ? 0.9 : 0.65);
        if (beat % 2 === 1) {
          hat.triggerAttackRelease('16n', time, 0.22);
        }
      }, beat * secondsPerBeat);
    }

    Tone.Transport.start('+0.05');
    runProgressLoop(duration, () => Tone.Transport.seconds);
  };

  const scheduleAudioSong = async (song: AudioSong, transpose: number, duration: number) => {
    if (transpose !== 0) {
      setErrorMessage(
        'Imported audio keeps perfect tempo only in its original key. For no-tempo-change transposition, use built-in synth songs or provide pre-shifted licensed files.',
      );
    }

    const primaryAudio = new Audio(song.audioUrl);
    primaryAudio.preload = 'auto';
    primaryAudio.currentTime = 0;
    primaryAudio.onended = () => finalizeRoundPlayback();

    const tracks = [primaryAudio];

    if (backingVocalsEnabled && song.backingVocalUrl) {
      const guideAudio = new Audio(song.backingVocalUrl);
      guideAudio.preload = 'auto';
      guideAudio.currentTime = 0;
      guideAudio.volume = 0.72;
      tracks.push(guideAudio);
    }

    audioRefs.current = tracks;
    await Promise.all(tracks.map((audio) => audio.play()));
    runProgressLoop(duration, () => primaryAudio.currentTime);
  };

  const startPlayback = async () => {
    if (!currentRound) {
      return;
    }

    try {
      setErrorMessage('');
      finishHandledRef.current = false;
      setCurrentSeconds(0);
      stopPlayback();

      if (currentRound.song.kind === 'synth') {
        await scheduleSynthSong(currentRound.song, currentRound.transpose, currentRound.duration);
      } else {
        await scheduleAudioSong(currentRound.song, currentRound.transpose, currentRound.duration);
      }

      setPlaybackReady(true);
      setPhase('singing');
    } catch (error) {
      stopPlayback();
      setErrorMessage(
        error instanceof Error
          ? error.message
          : 'Playback could not start. If this is an imported audio track, make sure the file URL is reachable from the site.',
      );
    }
  };

  const addPlayer = () => {
    const name = playerName.trim();

    if (!name) {
      setErrorMessage('Add a player name first.');
      return;
    }

    setPlayers((existing) => [
      ...existing,
      {
        id: createId(),
        name,
        rangeId: playerRangeId,
        score: 0,
      },
    ]);
    setPlayerName('');
    setErrorMessage('');
  };

  const updatePlayer = (playerId: string, patch: Partial<Player>) => {
    setPlayers((existing) =>
      existing.map((player) => (player.id === playerId ? { ...player, ...patch } : player)),
    );
  };

  const removePlayer = (playerId: string) => {
    setPlayers((existing) => existing.filter((player) => player.id !== playerId));
  };

  const toggleCategory = (category: string) => {
    setSelectedCategories((existing) =>
      existing.includes(category)
        ? existing.filter((item) => item !== category)
        : [...existing, category],
    );
  };

  const buildRounds = () => {
    if (players.length === 0) {
      setErrorMessage('You need at least one player.');
      return;
    }

    const pool = library.filter(
      (song) =>
        selectedCategories.includes(song.category) &&
        (selectedYear === 'all' || song.year === selectedYear),
    );

    if (pool.length === 0) {
      setErrorMessage('Pick at least one category with songs in it.');
      return;
    }

    const resetPlayers = players.map((player) => ({ ...player, score: 0 }));
    const playerOrder = Array.from({ length: roundCount }, (_, index) => resetPlayers[index % resetPlayers.length]);
    const shuffledSongs = shuffle(pool);
    const queuedRounds = playerOrder.map((player, index) => {
      const song = shuffledSongs[index % shuffledSongs.length];
      const transpose = getBestTranspose(song, getRangeById(player.rangeId));

      return {
        player,
        song,
        transpose,
        duration: getSongDurationSeconds(song),
        index,
      } satisfies ActiveRound;
    });

    setPlayers(resetPlayers);
    setRounds(queuedRounds);
    setRoundIndex(0);
    setRoundResults([]);
    setCurrentSeconds(0);
    setPhase('round-intro');
    setPlaybackReady(false);
    resetJudging();
    setErrorMessage('');
  };

  const submitJudging = () => {
    if (!currentRound) {
      return;
    }

    const totalPoints = judgeCrowdPoints + judgeStylePoints + judgeBraveryPoints;

    setPlayers((existing) =>
      existing.map((player) =>
        player.id === currentRound.player.id ? { ...player, score: player.score + totalPoints } : player,
      ),
    );
    setRoundResults((existing) => [
      ...existing,
      {
        singerId: currentRound.player.id,
        songId: currentRound.song.id,
        crowdPoints: judgeCrowdPoints + judgeStylePoints,
        guessPoints: judgeBraveryPoints,
      },
    ]);

    const isLastRound = roundIndex >= rounds.length - 1;

    if (isLastRound) {
      setPhase('results');
      return;
    }

    setRoundIndex((index) => index + 1);
    setCurrentSeconds(0);
    setPlaybackReady(false);
    setPhase('round-intro');
  };

  const importPack = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const pack = validatePack(parsed);
      mergePack(pack);
      setErrorMessage('');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Could not read the song pack.');
    } finally {
      event.target.value = '';
    }
  };

  const mergePack = (pack: SongPack, sourceUrl?: string) => {
    const normalizedPack = sourceUrl ? { ...pack, sourceUrl } : pack;
    setImportedPacks((existing) => {
      const withoutDuplicate = existing.filter(
        (entry) => entry.name !== normalizedPack.name && entry.sourceUrl !== normalizedPack.sourceUrl,
      );
      return [...withoutDuplicate, normalizedPack];
    });
    if (sourceUrl) {
      setRemoteFeedUrls((existing) => Array.from(new Set([...existing, sourceUrl])));
    }
    setPackMessage(
      `Loaded "${normalizedPack.name}" with ${normalizedPack.songs.length} song${normalizedPack.songs.length === 1 ? '' : 's'}${normalizedPack.updatedAt ? ` • updated ${normalizedPack.updatedAt}` : ''}.`,
    );
  };

  const fetchPackFromUrl = async (url: string) => {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Could not fetch song feed (${response.status}).`);
    }
    const parsed = (await response.json()) as unknown;
    const pack = validatePack(parsed);
    mergePack(pack, url);
  };

  const addRemoteFeed = async () => {
    const url = remoteFeedUrl.trim();
    if (!url) {
      setErrorMessage('Paste a hosted JSON song-feed URL first.');
      return;
    }

    try {
      await fetchPackFromUrl(url);
      setRemoteFeedUrl('');
      setErrorMessage('');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Could not fetch the remote song feed.');
    }
  };

  const refreshRemoteFeeds = async () => {
    if (remoteFeedUrls.length === 0) {
      setErrorMessage('No remote feed URLs have been added yet.');
      return;
    }

    try {
      await Promise.all(remoteFeedUrls.map((url) => fetchPackFromUrl(url)));
      setErrorMessage('');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'A remote feed refresh failed.');
    }
  };

  const stopRangeTest = async () => {
    if (testerCleanupRef.current) {
      await testerCleanupRef.current();
      testerCleanupRef.current = null;
    }
    setTesterRunning(false);
  };

  const startRangeTest = async () => {
    try {
      await stopRangeTest();
      setTesterLowMidi(null);
      setTesterHighMidi(null);
      setTesterPitch(null);

      testerCleanupRef.current = await createPitchTracker(
        (sample) => {
          setTesterPitch(sample);
          setTesterLowMidi((value) => (value === null ? sample.midi : Math.min(value, sample.midi)));
          setTesterHighMidi((value) => (value === null ? sample.midi : Math.max(value, sample.midi)));
        },
        () => {
          setTesterPitch(null);
        },
      );
      setTesterRunning(true);
      setErrorMessage('');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Microphone access failed.');
    }
  };

  const applySuggestedRange = () => {
    if (testerLowMidi === null || testerHighMidi === null) {
      return;
    }

    const suggestedRange = getSuggestedRangeFromSpan(testerLowMidi, testerHighMidi);
    setPlayerRangeId(suggestedRange.id);
    setTesterOpen(false);
  };

  const rankedPlayers = useMemo(
    () => [...players].sort((left, right) => right.score - left.score || left.name.localeCompare(right.name)),
    [players],
  );

  const currentLyricWindow = currentRound
    ? currentRound.song.lyrics.slice(activeLyricIndex, activeLyricIndex + 3)
    : [];

  return (
    <div className="app-shell">
      <header className="hero">
        <div>
          <p className="eyebrow">Blind Karaoke Party</p>
          <h1>Couch-friendly karaoke built for browser play and Xbox living-room chaos.</h1>
          <p className="hero-copy">
            Set up players, match songs to vocal ranges, hide the lyrics from the singer by turning them away, and let
            the crowd judge the glory afterward.
          </p>
        </div>
        <div className="hero-panel">
          <div className="stat">
            <strong>{players.length}</strong>
            <span>Players</span>
          </div>
          <div className="stat">
            <strong>{library.length}</strong>
            <span>Songs</span>
          </div>
          <div className="stat">
            <strong>{categories.length}</strong>
            <span>Categories</span>
          </div>
          <div className="stat">
            <strong>{roundCount}</strong>
            <span>Rounds</span>
          </div>
        </div>
      </header>

      <main className="layout">
        <section className="panel panel-primary">
          {phase === 'setup' && (
            <>
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Setup</p>
                  <h2>Build tonight&apos;s lineup</h2>
                </div>
                <div className="header-actions">
                  <button className="button button-ghost" type="button" onClick={() => setTesterOpen((value) => !value)}>
                    {testerOpen ? 'Hide range tester' : 'Open range tester'}
                  </button>
                  <button className="button button-accent" type="button" onClick={buildRounds}>
                    Start game
                  </button>
                </div>
              </div>

              <div className="two-column">
                <div className="card">
                  <h3>Players</h3>
                  <div className="inline-form">
                    <input
                      className="text-input"
                      type="text"
                      value={playerName}
                      onChange={(event) => setPlayerName(event.target.value)}
                      placeholder="Add a player name"
                    />
                    <select
                      className="select-input"
                      value={playerRangeId}
                      onChange={(event) => setPlayerRangeId(event.target.value)}
                    >
                      {vocalRanges.map((range) => (
                        <option key={range.id} value={range.id}>
                          {range.label}
                        </option>
                      ))}
                    </select>
                    <button className="button" type="button" onClick={addPlayer}>
                      Add
                    </button>
                  </div>

                  <div className="player-list">
                    {players.map((player) => {
                      const range = getRangeById(player.rangeId);
                      return (
                        <article className="player-card" key={player.id}>
                          <input
                            className="text-input"
                            type="text"
                            value={player.name}
                            onChange={(event) => updatePlayer(player.id, { name: event.target.value })}
                          />
                          <select
                            className="select-input"
                            value={player.rangeId}
                            onChange={(event) => updatePlayer(player.id, { rangeId: event.target.value })}
                          >
                            {vocalRanges.map((option) => (
                              <option key={option.id} value={option.id}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                          <p className="muted">
                            {range.spotlight} • {midiToName(range.low)} to {midiToName(range.high)}
                          </p>
                          <button className="button button-ghost" type="button" onClick={() => removePlayer(player.id)}>
                            Remove
                          </button>
                        </article>
                      );
                    })}
                  </div>
                </div>

                <div className="card">
                  <h3>Round settings</h3>
                  <label className="stack-field">
                    <span>Year filter</span>
                    <select
                      className="select-input"
                      value={selectedYear}
                      onChange={(event) =>
                        setSelectedYear(event.target.value === 'all' ? 'all' : Number(event.target.value))
                      }
                    >
                      <option value="all">All years</option>
                      {availableYears.map((year) => (
                        <option key={year} value={year}>
                          {year}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="stack-field">
                    <span>How many rounds?</span>
                    <input
                      className="range-input"
                      type="range"
                      min={1}
                      max={18}
                      value={roundCount}
                      onChange={(event) => setRoundCount(Number(event.target.value))}
                    />
                    <strong>{roundCount} total rounds</strong>
                  </label>

                  <div className="chip-grid">
                    {categories.map((category) => (
                      <button
                        key={category}
                        className={`chip ${selectedCategories.includes(category) ? 'chip-active' : ''}`}
                        type="button"
                        onClick={() => toggleCategory(category)}
                      >
                        {category}
                      </button>
                    ))}
                  </div>

                  <div className="help-box">
                    <p className="muted strongish">Built-in songs are original demos.</p>
                    <p className="muted">
                      Import your own JSON song packs for extra categories. Audio packs can point to karaoke MP3/OGG files
                      you host yourself.
                    </p>
                    <label className="button button-ghost upload-button">
                      Import song pack
                      <input type="file" accept="application/json" onChange={importPack} hidden />
                    </label>
                    <div className="inline-form single-line">
                      <input
                        className="text-input"
                        type="url"
                        value={remoteFeedUrl}
                        onChange={(event) => setRemoteFeedUrl(event.target.value)}
                        placeholder="https://example.com/pack.json"
                      />
                      <button className="button" type="button" onClick={addRemoteFeed}>
                        Add feed
                      </button>
                    </div>
                    <button className="button button-ghost" type="button" onClick={refreshRemoteFeeds}>
                      Refresh remote feeds
                    </button>
                    <label className="toggle-row">
                      <input
                        type="checkbox"
                        checked={backingVocalsEnabled}
                        onChange={(event) => setBackingVocalsEnabled(event.target.checked)}
                      />
                      <span>Backing vocals on by default</span>
                    </label>
                    <p className="muted">{packMessage}</p>
                    {remoteFeedUrls.length > 0 && (
                      <p className="muted">Saved feed sources: {remoteFeedUrls.length}</p>
                    )}
                  </div>
                </div>
              </div>

              {testerOpen && (
                <div className="card tester-card">
                  <div className="panel-heading compact">
                    <div>
                      <p className="eyebrow">Range Tester</p>
                      <h3>Find a likely vocal range with your microphone</h3>
                    </div>
                    <div className="header-actions">
                      {!testerRunning ? (
                        <button className="button button-accent" type="button" onClick={startRangeTest}>
                          Start mic test
                        </button>
                      ) : (
                        <button className="button button-ghost" type="button" onClick={() => void stopRangeTest()}>
                          Stop test
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="tester-grid">
                    <div className="tester-box">
                      <p className="muted strongish">Live note</p>
                      <h3>{testerPitch ? testerPitch.note : 'Listening...'}</h3>
                      <p className="muted">
                        {testerPitch ? `${testerPitch.frequency.toFixed(1)} Hz` : 'Hum or sing comfortable low and high notes'}
                      </p>
                    </div>
                    <div className="tester-box">
                      <p className="muted strongish">Detected span</p>
                      <h3>
                        {testerLowMidi !== null && testerHighMidi !== null
                          ? `${midiToNoteName(testerLowMidi)} to ${midiToNoteName(testerHighMidi)}`
                          : 'No stable notes yet'}
                      </h3>
                      <p className="muted">
                        {testerLowMidi !== null && testerHighMidi !== null
                          ? `Suggested preset: ${getSuggestedRangeFromSpan(testerLowMidi, testerHighMidi).label}`
                          : 'Sustain a note for a moment so the detector can lock on'}
                      </p>
                    </div>
                    <div className="tester-box">
                      <p className="muted strongish">Apply</p>
                      <button
                        className="button"
                        type="button"
                        onClick={applySuggestedRange}
                        disabled={testerLowMidi === null || testerHighMidi === null}
                      >
                        Use suggested range for new players
                      </button>
                    </div>
                  </div>
                </div>
              )}

              <div className="feature-grid">
                <article className="feature-card">
                  <h3>Blind karaoke flow</h3>
                  <p>The singer faces away while the crowd sees synced lyrics and keeps score.</p>
                </article>
                <article className="feature-card">
                  <h3>Vocal range matching</h3>
                  <p>Each round shifts key placement to sit closer to the singer&apos;s comfortable range.</p>
                </article>
                <article className="feature-card">
                  <h3>Browser and Xbox friendly</h3>
                  <p>Big buttons, simple focus flow, no paid backend, and static hosting only.</p>
                </article>
              </div>
            </>
          )}

          {phase !== 'setup' && currentRound && (
            <>
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Round {roundIndex + 1}</p>
                  <h2>{currentRound.player.name} is on deck</h2>
                </div>
                <div className="pill-row">
                  <span className="pill">{currentRound.song.category}</span>
                  <span className="pill">{currentRound.song.difficulty}</span>
                  <span className="pill">{summarizeTranspose(currentRound.transpose)}</span>
                </div>
              </div>

              <div className="game-grid">
                <section className="stage-card">
                  <div className="stage-banner">
                    <span>Singer instruction</span>
                    <strong>Turn away from the screen now.</strong>
                  </div>

                  <h3>{currentRound.song.title}</h3>
                  <p className="song-meta">
                    {currentRound.song.artist} • {currentRound.song.year} • {currentRound.song.description}
                  </p>
                  <p className="muted">
                    Suggested singer range: {getRangeById(currentRound.player.rangeId).label} •{' '}
                    {midiToName(getRangeById(currentRound.player.rangeId).low)} to{' '}
                    {midiToName(getRangeById(currentRound.player.rangeId).high)}
                  </p>

                  {phase === 'round-intro' && (
                    <div className="stack-actions">
                      <p className="host-note">
                        Host tip: let the crowd read the screen, point the singer away, then fire the track.
                      </p>
                      <button className="button button-accent button-large" type="button" onClick={startPlayback}>
                        Start song
                      </button>
                    </div>
                  )}

                  {phase === 'singing' && (
                    <div className="stack-actions">
                      <div className="progress-card">
                        <div className="progress-topline">
                          <span>{currentRound.song.title}</span>
                          <span>
                            {Math.floor(currentSeconds)}s / {Math.floor(currentRound.duration)}s
                          </span>
                        </div>
                        <div className="progress-track">
                          <div
                            className="progress-fill"
                            style={{ width: `${clamp((currentSeconds / currentRound.duration) * 100, 0, 100)}%` }}
                          />
                        </div>
                      </div>
                      <button className="button button-ghost" type="button" onClick={finalizeRoundPlayback}>
                        End round early
                      </button>
                    </div>
                  )}

                  {phase === 'judging' && (
                    <div className="judge-card">
                      <h4>Score the performance</h4>
                      <label className="stack-field">
                        <span>Crowd hype</span>
                        <input
                          className="range-input"
                          type="range"
                          min={0}
                          max={300}
                          step={50}
                          value={judgeCrowdPoints}
                          onChange={(event) => setJudgeCrowdPoints(Number(event.target.value))}
                        />
                        <strong>{judgeCrowdPoints} pts</strong>
                      </label>
                      <label className="stack-field">
                        <span>Lyric confidence</span>
                        <input
                          className="range-input"
                          type="range"
                          min={0}
                          max={200}
                          step={25}
                          value={judgeStylePoints}
                          onChange={(event) => setJudgeStylePoints(Number(event.target.value))}
                        />
                        <strong>{judgeStylePoints} pts</strong>
                      </label>
                      <label className="stack-field">
                        <span>Bravery bonus</span>
                        <input
                          className="range-input"
                          type="range"
                          min={0}
                          max={150}
                          step={25}
                          value={judgeBraveryPoints}
                          onChange={(event) => setJudgeBraveryPoints(Number(event.target.value))}
                        />
                        <strong>{judgeBraveryPoints} pts</strong>
                      </label>
                      <button className="button button-accent" type="button" onClick={submitJudging}>
                        Lock score and continue
                      </button>
                    </div>
                  )}
                </section>

                <section className="lyrics-card">
                  <div className="lyrics-header">
                    <div>
                      <p className="eyebrow">Crowd lyrics</p>
                      <h3>On-screen singalong</h3>
                    </div>
                    <p className="muted">
                      Playback engine: {currentRound.song.kind === 'synth' ? 'Built-in original backing' : 'Imported audio backing'}
                    </p>
                  </div>

                  <div className="lyrics-window">
                    {currentLyricWindow.map((cue, index) => (
                      <p
                        key={`${cue.time}-${cue.text}`}
                        className={`lyric-line ${index === 0 ? 'lyric-line-active' : ''}`}
                      >
                        {cue.text}
                      </p>
                    ))}
                  </div>

                  <div className="host-panel">
                    <p className="muted strongish">Host hint</p>
                    <p>{currentRound.song.hint}</p>
                    <label className="toggle-row">
                      <input
                        type="checkbox"
                        checked={backingVocalsEnabled}
                        onChange={(event) => setBackingVocalsEnabled(event.target.checked)}
                      />
                      <span>Backing vocals {backingVocalsEnabled ? 'enabled' : 'disabled'}</span>
                    </label>
                    <label className="stack-field compact-field">
                      <span>Lyric timing offset</span>
                      <input
                        className="range-input"
                        type="range"
                        min={-1200}
                        max={1200}
                        step={50}
                        value={lyricOffsetMs}
                        onChange={(event) => setLyricOffsetMs(Number(event.target.value))}
                      />
                      <strong>{lyricOffsetMs > 0 ? `+${lyricOffsetMs}` : lyricOffsetMs} ms</strong>
                    </label>
                    <p className="muted">
                      Key shift: {summarizeTranspose(currentRound.transpose)} • singer-focused range fit for{' '}
                      {currentRound.player.name}
                    </p>
                    {currentRound.song.kind === 'audio' && currentRound.song.youtubeUrl && (
                      <p className="muted">
                        Reference video: <a href={currentRound.song.youtubeUrl} target="_blank" rel="noreferrer">YouTube link</a>
                      </p>
                    )}
                    {!playbackReady && phase === 'round-intro' && (
                      <p className="muted">
                        Browser audio starts on the first button press. On Xbox, launch the site in Microsoft Edge and use the
                        controller to focus the Start song button.
                      </p>
                    )}
                  </div>
                </section>
              </div>
            </>
          )}

          {phase === 'results' && (
            <>
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Results</p>
                  <h2>Final leaderboard</h2>
                </div>
                <button className="button button-accent" type="button" onClick={() => setPhase('setup')}>
                  Back to setup
                </button>
              </div>

              <div className="leaderboard">
                {rankedPlayers.map((player, index) => (
                  <article className="leaderboard-row" key={player.id}>
                    <span className="leader-position">#{index + 1}</span>
                    <div>
                      <strong>{player.name}</strong>
                      <p className="muted">{getRangeById(player.rangeId).label}</p>
                    </div>
                    <strong className="leader-score">{player.score} pts</strong>
                  </article>
                ))}
              </div>

              <div className="results-grid">
                {roundResults.map((result, index) => {
                  const player = players.find((entry) => entry.id === result.singerId);
                  const song = library.find((entry) => entry.id === result.songId);

                  return (
                    <article className="result-card" key={`${result.singerId}-${result.songId}-${index}`}>
                      <p className="eyebrow">Round {index + 1}</p>
                      <h3>{player?.name}</h3>
                      <p className="muted">
                        {song?.title} • {song?.category}
                      </p>
                      <p>{result.crowdPoints + result.guessPoints} total points</p>
                    </article>
                  );
                })}
              </div>
            </>
          )}

          {errorMessage && <p className="error-banner">{errorMessage}</p>}
        </section>

        <aside className="sidebar">
          <section className="panel">
            <div className="panel-heading compact">
              <div>
                <p className="eyebrow">Scoreboard</p>
                <h2>Current standings</h2>
              </div>
            </div>
            <div className="leaderboard compact-board">
              {rankedPlayers.map((player) => (
                <article className="leaderboard-row" key={player.id}>
                  <div>
                    <strong>{player.name}</strong>
                    <p className="muted">{getRangeById(player.rangeId).label}</p>
                  </div>
                  <strong className="leader-score">{player.score}</strong>
                </article>
              ))}
            </div>
          </section>

          <section className="panel">
            <div className="panel-heading compact">
              <div>
                <p className="eyebrow">Hosting</p>
                <h2>Free deploy path</h2>
              </div>
            </div>
            <ol className="steps">
              <li>Run <code>npm install</code> and <code>npm run build</code>.</li>
              <li>Upload the <code>dist</code> folder to GitHub Pages, Cloudflare Pages, or Netlify.</li>
              <li>Open the site in Xbox Microsoft Edge, then play with a controller and one button to start audio.</li>
            </ol>
            <p className="muted">
              Imported audio files need to be hosted alongside the site or on another URL that allows browser playback.
            </p>
          </section>
        </aside>
      </main>
    </div>
  );
}

export default App;
