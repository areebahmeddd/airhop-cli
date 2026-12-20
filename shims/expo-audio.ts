// expo-audio for Node. The node records and plays nothing (live voice stays on
// the phone), so there is no audio session to configure.

export interface AudioMode {
  playsInSilentMode: boolean;
  interruptionMode: "mixWithOthers" | "doNotMix" | "duckOthers";
  interruptionModeAndroid?: "doNotMix" | "duckOthers";
  allowsRecording: boolean;
  shouldPlayInBackground: boolean;
  shouldRouteThroughEarpiece: boolean;
  allowsBackgroundRecording?: boolean;
}

export async function setAudioModeAsync(
  _mode: Partial<AudioMode>,
): Promise<void> {}
