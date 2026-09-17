Make the symbol tool draw symbol "zones" into the level, which are pinned in place, and sort of transparent/overlay, with a simple box collider. Rather than drawing symbols wherever and having them spawn at the center of the detected char, instead you draw into this box (within the level) and it spawns in its output zone the value that we would have spawned in current code. This gives users an interface that they can thus build their own custom symbol decoders, which otherwise appear to be identical to the main one, unless they customize the appearance. But _this_ lets them build custom interfaces. And to maybe attach fixed/in-game-derived data to it, by someday extending the metaphor of the "symbol factory". That is, to add an input to it, which allows parameterizing it (for example by refusing to autoparse it and passing perhapas the stroke data itself into the level, which would allow i.e. Logo-like custom game/level design pipelines from arbitrary filters. But all of this is probably way too ambitious, just build the simple symbol factory for now. 
This factory  must be "push"-style though. The drawn symbol falls or flies out of it as soon as it's recognized. It doesn't wait for someone to grab it from a return slot.
Note that the drawing into that factory still needs to be recorded, though it's possible that it falls naturally out of recording the cursor's interaction into the canavs, and doesn't need to be explicitly recorded as something separate? That's up to you.

Revy integration? Rust rewrite / integration with the 3d bevy side? SurrealDB as data store for this rather than building on top of s2?

automatic stem splitting -- ableton offers vocals drum bass and others. the python stuff i looked at offers more. how hard can it be?

Vocoder -- that's a friggin awesome effect. controlling instruments with your voice -- nothin like it.:

Automatic eval once expression is created -- just for convenience?

Add mary had a little lamb sequence example, or at least write on the little map the actual notes as well.
