# Interactive Programming Curriculum Game
## "Witness meets Pyret" - Discovery-based Programming Education

**Target**: Transform DCIC "Introduction to Programming" into an explorable game world

**Inspiration**: Tunic (secret language), The Witness (environmental puzzles), Braid (mechanics as metaphor)

---

## 🎯 Core Philosophy

### Traditional Curriculum (DCIC)
```
Read text → See example → Do exercise → Check answer
```

### Our Game
```
See pattern → Experiment → Discover rule → Apply creatively
```

**Key Insight**: Programming concepts ARE puzzles. Don't explain them—make them explorable.

---

## 🗺️ World Structure

### The Programming Island

A physical island divided into regions, each teaching one DCIC section:

```
            [Mountains: Trees]
                    |
        [Forest: Structured Data]
                    |
    [Village: Lists]──[Lake: Tabular Data]
                    |
            [Beach: Basic Data] ← START HERE
                    |
            [Dock: Tutorial]
```

**Progression**: Linear with optional exploration  
**Gating**: Solve core puzzles to unlock new areas  
**Backtracking**: Old areas gain new meaning with new knowledge

---

## 📚 Curriculum Mapping

### 1. **Tutorial Dock** (5 minutes)
**Teaches**: Movement, interaction, PC usage

**Puzzles**:
- Walk to a PC
- Double-click to enter
- Press a key in Pyret REPL
- Exit with ESC
- Move an object in the world

**Pyret Concepts**: None yet—just interface

**Completion**: Gate opens to Beach

---

### 2. **Beach: Basic Data** (Section 3)
**Core Question**: *What can a computer hold?*

#### World Layout
```
[Number Tide Pools]  [String Shore]  [Image Cliffs]
         \                 |              /
          \                |             /
           [Expression Sandcastle]
                     |
              [Flag Monument] ← Boss
```

#### 2.1 Number Tide Pools (3.1.2 Numbers)

**Environment**:
- Tide pools contain glowing numbers floating in water
- Stepping on numbers makes them sink/rise
- PCs show simple arithmetic

**Puzzles**:
1. **Pool Depth**: Touch numbers to see values (1, 2, 3.14, -5)
2. **Combining Waters**: Two pools connect—what's 3 + 5?
3. **Mystery Pool**: Shows `2 * 4` — touch to reveal 8
4. **Overflow**: Pool too full (999999999...) — still works!

**Pyret Discovery**: 
```pyret
# PC shows:
2 + 3
5

# Another PC:
10 - 7
3
```

**No Explanation Given**: Players discover math works

**Learning Outcome**: Numbers exist, can be combined

---

#### 2.2 String Shore (3.1.5 Strings)

**Environment**:
- Driftwood logs with words carved on them
- Logs can be dragged together
- When logs touch, words combine

**Puzzles**:
1. **Name Tag**: Find logs "Hello, " + your name
2. **Sentence Building**: Arrange logs to make "The cat sat"
3. **Quote Marks**: Some logs have `"quotes"` — why?
4. **Broken Log**: `"Hello` (no closing quote) — PC shows error!

**Pyret Discovery**:
```pyret
# PC 1:
"Hello"
"Hello"

# PC 2:
"Hello" + " " + "World"
"Hello World"

# PC 3 (error):
"Unfinished
# Error: String not terminated
```

**Learning Outcome**: Text is data, can be combined

---

#### 2.3 Expression Sandcastle (3.1.3 Expressions)

**Environment**:
- Large sandcastle with formula carved in sand
- Each "room" is an expression
- Walk through = evaluate

**Puzzles**:
1. **Simple Path**: `2 + 3` corridor, exit shows 5
2. **Nested Rooms**: 
   ```
   Outer room: 10 + [inner room]
   Inner room: 2 * 3
   Exit: 16
   ```
3. **Order Matters**: 
   - Path A: `(2 + 3) * 4` → 20
   - Path B: `2 + (3 * 4)` → 14
   - Same numbers, different routes, different results!

**Pyret Discovery**:
```pyret
# PC at fork:
(2 + 3) * 4
20

2 + (3 * 4)
14
```

**"Aha!" Moment**: Parentheses change order, just like walking different paths!

**Learning Outcome**: Expressions have structure, order matters

---

#### 2.4 Image Cliffs (3.1.6 Images)

**Environment**:
- Cliff face with colored rock layers
- PCs let you "paint" shapes
- Shapes physically appear in world

**Puzzles**:
1. **First Shape**:
   ```pyret
   circle(50, "solid", "red")
   # Red circle appears on cliff
   ```

2. **Combining Shapes**:
   ```pyret
   above(circle(30, "solid", "blue"),
         square(40, "solid", "green"))
   # Blue circle on green square appears
   ```

3. **Nesting**:
   ```pyret
   overlay(
     circle(20, "solid", "yellow"),
     circle(50, "solid", "red")
   )
   # Yellow dot on red circle (sun!)
   ```

4. **Mystery Function**:
   - PC shows `beside(?, ?)`
   - Must fill in the blanks
   - Creates two shapes side-by-side

**Learning Outcome**: Functions take inputs, produce outputs; images are data

---

#### 2.5 Flag Monument (BOSS: 3.1.6.2 Making a Flag)

**Challenge**: Create the flag of [random country]

**Given**:
- Reference image of flag
- PC with image functions
- Your discovered knowledge

**Example** (Japan):
```pyret
overlay(
  circle(50, "solid", "red"),
  rectangle(200, 133, "solid", "white")
)
```

**Success**: Flag monument rises from sand, reveals path to Village

**Learning Outcome**: Combine basic data to create complex output

---

### 3. **Lake: Tabular Data** (Section 4)

**Core Question**: *How do we organize information?*

#### World Layout
```
[Fishing Dock: Loading Tables]
         |
[Sorting Whirlpool: Filter/Sort]
         |
[Coral Reef: Select Columns]
         |
[Island Survey: Build Tables]
```

#### 3.1 Fishing Dock (Load & Display)

**Environment**: 
- Dock with fishing nets
- Each net catches different "data fish"
- PC shows table of fish caught

**Puzzle**:
```pyret
fish-table = table: name, size, color
  row: "Tuna", 12, "blue"
  row: "Salmon", 8, "pink"
  row: "Shark", 20, "gray"
end

fish-table
# Table displays visually in world
```

**Visual**: Actual fish swimming in tank, labeled with data

**Learning Outcome**: Tables organize related data in rows/columns

---

#### 3.2 Sorting Whirlpool (Filter/Sort)

**Environment**:
- Whirlpool that sorts fish by size/color
- Different pipes route different fish

**Puzzles**:
1. **Filter Big Fish**:
   ```pyret
   big-fish = fish-table.filter(size > 10)
   # Only Tuna and Shark remain
   ```
   Visual: Small fish get sucked into "reject" pipe

2. **Sort by Size**:
   ```pyret
   fish-table.order-by(size, true)
   # Ascending order
   ```
   Visual: Fish arrange themselves in line

**Learning Outcome**: Tables can be filtered and sorted

---

#### 3.3 Coral Reef (Select Columns)

**Environment**:
- Coral with different "lenses" that show different attributes
- Red lens: shows only color
- Blue lens: shows only size

**Puzzle**:
```pyret
fish-table.select("name", "size")
# Color column disappears
```

**Visual**: Fish become transparent except for selected attributes

**Learning Outcome**: Can focus on specific columns

---

#### 3.4 Island Survey (BOSS: Build Table)

**Challenge**: Survey the island's plants

**Given**:
- Empty table template
- 10 plants to find
- Must record: name, location, height

**Solution**:
```pyret
plants = table: name, location, height
  row: "Palm", "Beach", 20
  row: "Fern", "Forest", 2
  ...
end
```

**Success**: Complete survey reveals hidden cave (next area)

---

### 4. **Village: Lists** (Section 5)

**Core Question**: *How do we work with sequences?*

#### World Layout
```
[Market: List Basics]
         |
[Workshop: Map/Filter]
         |
[Library: Recursion]
         |
[Town Hall: List Processing BOSS]
```

#### 4.1 Market (List Construction)

**Environment**:
- Merchant's stall
- Shopping list on PC
- Items in boxes

**Puzzles**:
1. **Empty List**:
   ```pyret
   [list: ]
   # Empty basket
   ```

2. **Add Items**:
   ```pyret
   [list: "apple", "bread", "fish"]
   # Basket fills
   ```

3. **Link and First/Rest**:
   ```pyret
   shopping = link("apple", link("bread", empty))
   shopping.first  # "apple"
   shopping.rest   # [list: "bread"]
   ```

**Visual**: Physical chain of items, can take first and see rest

**Learning Outcome**: Lists are sequences, can be built and decomposed

---

#### 4.2 Workshop (Map/Filter)

**Environment**:
- Assembly line with items
- Machines that transform items
- Filters that remove items

**Puzzles**:
1. **Doubler Machine**:
   ```pyret
   [list: 1, 2, 3].map({(n): n * 2})
   # [list: 2, 4, 6]
   ```
   Visual: Items go in, come out doubled

2. **Filter Evens**:
   ```pyret
   [list: 1, 2, 3, 4].filter({(n): num-modulo(n, 2) == 0})
   # [list: 2, 4]
   ```
   Visual: Odd items drop into "reject" chute

**"Aha!" Moment**: One operation applies to ALL items—like a machine!

**Learning Outcome**: Functions can transform/filter entire lists

---

#### 4.3 Library (Recursion)

**Environment**:
- Books on shelves
- Each book contains a riddle about the next book
- Must solve recursively

**Puzzles**:
1. **Countdown**:
   ```pyret
   fun countdown(n):
     if n == 0:
       "Blast off!"
     else:
       n + " " + countdown(n - 1)
     end
   end
   ```
   Visual: Books stacked, each refers to smaller stack

2. **Sum List**:
   ```pyret
   fun sum(nums):
     if nums.length() == 0:
       0
     else:
       nums.first + sum(nums.rest)
     end
   end
   ```

**Visual**: Librarian picks first book, asks assistant to sum the rest

**Learning Outcome**: Functions can call themselves on smaller problems

---

#### 4.4 Town Hall (BOSS: Process Votes)

**Challenge**: Count votes in election

**Given**:
- List of votes: `[list: "Alice", "Bob", "Alice", "Alice", "Bob"]`
- Must count each candidate

**Solution** (student discovers):
```pyret
fun count-votes(votes, candidate):
  votes.filter({(v): v == candidate}).length()
end

alice-votes = count-votes(votes, "Alice")  # 3
bob-votes = count-votes(votes, "Bob")      # 2
```

**Success**: Winner announced, unlock Forest

---

### 5. **Forest: Structured Data** (Section 6)

**Core Question**: *How do we create custom types?*

#### World Layout
```
[Mushroom Ring: Data Definitions]
         |
[Animal Tracks: Pattern Matching]
         |
[Tree Hollows: Nested Data]
         |
[Druid Circle: BOSS]
```

#### 5.1 Mushroom Ring (Data Definitions)

**Environment**:
- Mushrooms grow in patterns
- Each species has distinct properties
- Create taxonomy

**Puzzles**:
1. **Define Species**:
   ```pyret
   data Mushroom:
     | shroom(cap-color, stem-height, edible)
   end
   
   red-cap = shroom("red", 5, false)
   ```

2. **Access Fields**:
   ```pyret
   red-cap.cap-color  # "red"
   red-cap.edible     # false
   ```

**Visual**: Place mushroom on inspection table, PC shows properties

**Learning Outcome**: Can define custom data structures

---

#### 5.2 Animal Tracks (Pattern Matching)

**Environment**:
- Forest floor with different animal tracks
- Must identify animal from track pattern

**Puzzles**:
```pyret
data Animal:
  | deer(antlers)
  | bear(size)
  | rabbit(speed)
end

fun describe(animal):
  cases (Animal) animal:
    | deer(has-antlers) => 
        if has-antlers: "Buck" else: "Doe" end
    | bear(s) => 
        if s > 500: "Grizzly" else: "Black bear" end
    | rabbit(spd) => "Hops at " + tostring(spd)
  end
end
```

**Visual**: Track transforms into animal when identified correctly

**Learning Outcome**: Pattern matching extracts data from structures

---

#### 5.3 Tree Hollows (Nested Data)

**Environment**:
- Tree with hollows inside hollows
- Each hollow contains an item or another hollow

**Puzzle**:
```pyret
data Tree:
  | leaf(value)
  | node(left-tree, right-tree)
end

my-tree = node(
  leaf(5),
  node(leaf(3), leaf(7))
)
```

**Visual**: Literally a tree with branches!

**Learning Outcome**: Data can contain itself (recursive structures)

---

#### 5.4 Druid Circle (BOSS: Create Inventory System)

**Challenge**: Build RPG-style inventory

**Requirements**:
- Items have: name, type, value
- Types: weapon, armor, potion
- Different types have different properties

**Solution**:
```pyret
data Item:
  | weapon(name, damage)
  | armor(name, defense)
  | potion(name, healing)
end

data Inventory:
  | inv(items :: List<Item>)
end

fun total-value(inv):
  inv.items.map(item-value).sum()
end

fun item-value(item):
  cases (Item) item:
    | weapon(_, dmg) => dmg * 10
    | armor(_, def) => def * 8
    | potion(_, heal) => heal * 2
  end
end
```

**Success**: Working inventory system, unlock Mountains

---

### 6. **Mountains: Trees** (Section 7)

**Core Question**: *How do we organize hierarchical data?*

#### World Layout
```
[Root Cave: Binary Trees]
         |
[Branching Paths: Tree Traversal]
         |
[Echo Valley: Tree Recursion]
         |
[Summit: BOSS]
```

#### 6.1 Root Cave (Binary Search Trees)

**Environment**:
- Cave system where left = smaller, right = bigger
- Find treasure using BST rules

**Visual**:
```
        [50]
       /    \
     [25]   [75]
     /  \   /  \
  [10][40][60][90]
```

**Puzzle**: "Find 60"
- Start at 50: go right (60 > 50)
- At 75: go left (60 < 75)
- Found!

**Pyret**:
```pyret
data BST:
  | leaf
  | node(value, left, right)
end

fun search(tree, target):
  cases (BST) tree:
    | leaf => false
    | node(v, l, r) =>
        if v == target: true
        else if target < v: search(l, target)
        else: search(r, target)
        end
  end
end
```

**Learning Outcome**: Binary trees enable fast searching

---

#### 6.2 Branching Paths (Traversal)

**Environment**:
- Mountain paths branch
- Different routes visit nodes in different orders

**Puzzles**:
1. **In-order**: Left, Root, Right
2. **Pre-order**: Root, Left, Right  
3. **Post-order**: Left, Right, Root

**Visual**: Paths light up in different colors for each traversal

**Learning Outcome**: Order of visiting nodes matters

---

#### 6.3 Echo Valley (Tree Recursion)

**Environment**:
- Shout into valley, echo comes back with answer
- Echo represents recursive return

**Puzzles**:
```pyret
fun tree-sum(tree):
  cases (BST) tree:
    | leaf => 0
    | node(v, l, r) =>
        v + tree-sum(l) + tree-sum(r)
  end
end

fun tree-height(tree):
  cases (BST) tree:
    | leaf => 0
    | node(_, l, r) =>
        1 + num-max(tree-height(l), tree-height(r))
  end
end
```

**Visual**: Echoes combine as they return up the mountain

**Learning Outcome**: Trees processed recursively

---

#### 6.4 Summit (BOSS: Path Finder)

**Challenge**: Find shortest path through mountain

**Given**:
- Tree of waypoints
- Must find path from base to summit
- Return list of steps

**Solution** (student discovers):
```pyret
data Path:
  | found(steps :: List<String>)
  | not-found
end

fun find-path(tree, target):
  cases (BST) tree:
    | leaf => not-found
    | node(v, l, r) =>
        if v == target:
          found([list: v])
        else:
          cases (Path) find-path(l, target):
            | found(steps) => found(link(v, steps))
            | not-found =>
                cases (Path) find-path(r, target):
                  | found(steps) => found(link(v, steps))
                  | not-found => not-found
                end
          end
        end
  end
end
```

**Success**: Reach summit, game complete!

---

## 🎮 Game Mechanics

### Core Loop
1. **Explore** - Find PCs in environment
2. **Experiment** - Try Pyret code in REPL
3. **Discover** - Notice patterns
4. **Apply** - Use in puzzle
5. **Unlock** - Progress to new area

### PC Types

#### 1. **Read-Only PC** (Reference)
- Shows example code
- Always available
- Can't modify

#### 2. **REPL PC** (Experimentation)
- Interactive prompt
- Try anything
- Safe sandbox

#### 3. **Puzzle PC** (Challenge)
- Specific task
- Must produce correct output
- Validates solution

#### 4. **Visual PC** (Demonstration)
- Code affects world directly
- See results physically
- Bridges code ↔ world

### Feedback Systems

#### Visual Feedback
- ✅ Correct: Gate opens, light shines, music plays
- ❌ Wrong: Gate stays shut, red flash
- ⚠️ Error: PC screen glitches, shows error (minimal text)

#### Environmental Storytelling
- **Before solving area**: Dark, gated, mysterious
- **After solving**: Bright, open, functional
- **Re-visiting**: NPCs appear with hints for future areas

#### Progress Tracking
- Pedestals show completed puzzles (like Witness obelisks)
- Map shows unlocked regions
- Journal (optional) records discovered patterns

---

## 🎨 Art & Atmosphere

### Visual Style
- **Low-poly 3D** or **Pixel art 2D**
- **Minimal UI** - No health bars, just pure exploration
- **Symbolic** - Icons over words where possible

### Color Language
- 🔵 Blue PCs = Examples (safe)
- 🟢 Green PCs = Experimentation (interactive)
- 🟡 Yellow PCs = Puzzles (challenge)
- 🔴 Red PCs = Bosses (major challenge)

### Sound Design
- **Ambient**: Ocean waves at Beach, birds in Forest
- **Success**: Harmonious chime
- **Error**: Discordant beep (not punishing!)
- **Discovery**: "Aha!" musical swell

---

## 🏗️ Implementation Phases

### Phase 1: Proof of Concept (2 weeks)
**Goal**: Validate core mechanics

**Deliverables**:
- ✅ Beach area (Basic Data) fully playable
- ✅ 3 puzzle types working
- ✅ Pyret integration functional
- ✅ One "boss" puzzle

**Success Criteria**: 
- Playtesters learn numbers + strings + images without reading text
- "Aha!" moment observed in 80%+ of playtesters

---

### Phase 2: Content Production (8 weeks)
**Goal**: Build out full curriculum

**Deliverables**:
- Lake (Tabular Data)
- Village (Lists)
- Forest (Structured Data)  
- Mountains (Trees)

**Weekly Targets**:
- Week 1-2: Lake
- Week 3-4: Village
- Week 5-6: Forest
- Week 7-8: Mountains

---

### Phase 3: Polish & Playtesting (4 weeks)
**Goal**: Refine difficulty curve

**Tasks**:
- Balance puzzle difficulty
- Add hints (subtle environmental)
- Smooth progression gates
- Fix bugs
- Add accessibility options

---

### Phase 4: Meta-Layers (2 weeks)
**Goal**: Add depth for advanced players

**Features**:
- **Secret Language**: Scattered notes in Pyret syntax explaining world
- **Speed Run**: Time attack mode
- **Challenge Puzzles**: Optional ultra-hard puzzles
- **Pyret Manual**: Unlockable in-game (for those who want direct learning)

---

## 📊 Success Metrics

### Educational Goals
- ✅ Students can write basic Pyret programs
- ✅ Understand functions, data types, tables, lists, trees
- ✅ Read and understand code patterns
- ✅ Debug simple errors

### Engagement Goals
- ⏱️ Average session: 45+ minutes
- 🔄 Return rate: 60%+ come back next day
- 🎯 Completion: 40%+ finish Beach area
- 💬 Word of mouth: 30%+ tell friends

### Comparison to Traditional
**Traditional DCIC Chapter**:
- Read: 2 hours
- Do exercises: 1 hour
- Retention: ~30% after 1 week

**Our Game** (target):
- Play: 3 hours
- Retention: ~70% after 1 week (learning by doing)

---

## 🎯 Next Steps

### Immediate (This Week)
1. ✅ Review this plan with stakeholders
2. ⬜ Sketch Beach area layout (map)
3. ⬜ Design 3 core puzzles (Number Pools, String Shore, Image Cliffs)
4. ⬜ Prototype one puzzle in LittleJS

### Short-term (This Month)
1. ⬜ Build Beach region
2. ⬜ Integrate PyretMinigame for all PC types
3. ⬜ Playtest with 5-10 users
4. ⬜ Iterate based on feedback

### Long-term (This Quarter)
1. ⬜ Complete all 5 regions
2. ⬜ Professional playtest (20+ users)
3. ⬜ Beta release to educators
4. ⬜ Gather data vs. traditional curriculum

---

## 🤔 Open Questions

1. **Difficulty Curve**: How steep? Witness is HARD. Is that okay for intro programming?

2. **Hint System**: When stuck, what do we show?
   - Environmental clues only?
   - Optional text hints?
   - Video walkthrough?

3. **Multiplayer**: Could students solve puzzles together? (Async or real-time?)

4. **Assessment**: How do educators track student progress?
   - Dashboard showing completed puzzles?
   - Export Pyret code written?
   - Quiz mode?

5. **Accessibility**:
   - Colorblind modes?
   - Screen reader support?
   - Simplified controls?

6. **Platform**: 
   - Web-only (easier deployment)?
   - Desktop app (better performance)?
   - Mobile? (harder with Pyret integration)

---

## 💡 Design Principles

### 1. **Show, Don't Tell**
❌ "Functions take arguments and return values"  
✅ PC shows `circle(50, "red")` → red circle appears

### 2. **Fail Fast, Fail Safe**
- Errors should be immediate
- Never punishing
- Always recoverable
- Explain through example, not text

### 3. **Respect Player Intelligence**
- No hand-holding
- Trust them to figure it out
- Provide tools, not solutions

### 4. **Embrace Confusion**
- Being stuck is part of learning
- "Aha!" moments require struggle
- Hints should nudge, not solve

### 5. **Make the Abstract Concrete**
- Lists = Physical chains
- Trees = Actual trees
- Functions = Machines
- Data = Tangible objects

---

## 🎬 Example Playthrough: First 10 Minutes

**0:00** - Wake up on dock  
**0:30** - Find first PC, press key, see "Hello, World!"  
**1:00** - Walk to beach, see glowing tide pools  
**1:30** - Step on pool with `2 + 3`, see 5 appear  
**2:00** - Find PC showing math operations, experiment  
**3:00** - Solve "fill the pool to 10" puzzle by typing `7 + 3`  
**4:00** - Gate opens, access String Shore  
**4:30** - See driftwood logs with words  
**5:00** - Drag "Hello" + "World" together  
**6:00** - PC shows string concatenation  
**7:00** - Build sentence "The cat sat" from logs  
**8:00** - Find broken log `"Unclosed` → error!  
**9:00** - Fix by adding closing quote  
**9:30** - Gate opens to Expression Sandcastle  
**10:00** - "What's inside?"

**Player has learned**:
- Numbers can be combined
- Strings can be concatenated
- Syntax matters (quotes)
- Experimentation is safe
- Puzzles unlock progress

**Without reading a single paragraph of text.**

---

## 🚀 Why This Will Work

### Precedent: Successful Educational Games
- **Human Resource Machine** - Assembly programming through puzzles
- **Zachtronics Games** - Complex systems made playful
- **Kerbal Space Program** - Orbital mechanics by experimentation
- **Portal** - Physics concepts through play

### Our Advantages
- ✅ Real programming language (Pyret)
- ✅ Maps to actual curriculum (DCIC)
- ✅ Visual feedback (images/tables)
- ✅ Browser-based (accessible)
- ✅ Progressive complexity (like Witness)

### Unique Value Proposition
**"The only programming course that feels like a puzzle game"**

Not edutainment. Not gamification.  
**A puzzle game that teaches programming as a natural consequence of play.**

---

**Status**: 📋 PLAN DRAFTED  
**Next**: 👤 Review with stakeholders → 🔨 Build prototype  
**Timeline**: Prototype in 2 weeks, Beta in 3 months  
**Success**: Players learn Pyret without realizing they're in a "course"
