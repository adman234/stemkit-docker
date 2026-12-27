import SignalsmithStretch from 'signalsmith-stretch'
import workletUrl from 'signalsmith-stretch?url'

/* The pitch shifter's audio worklet is normally built from the library's own
   source text, in the page. Minifying renames a variable that text relies on,
   so in this build the worklet stopped with "ze is not defined" and the player
   said "Pitch shifter failed to load". The library file is also a worklet on
   its own, so the untouched file is served and loaded instead */
SignalsmithStretch.moduleUrl = workletUrl
