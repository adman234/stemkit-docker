// Minimal types for only what pitch.ts uses
declare module 'signalsmith-stretch' {
  export interface StretchNode extends AudioNode {
    schedule(change: { active?: boolean; semitones?: number; formantCompensation?: boolean }): void
    latency(): Promise<number>
  }
  const SignalsmithStretch: {
    (ctx: BaseAudioContext): Promise<StretchNode>
    // where to load the worklet from, instead of building it in the page
    moduleUrl?: string
  }
  export default SignalsmithStretch
}

declare module 'signalsmith-stretch?url' {
  const url: string
  export default url
}
