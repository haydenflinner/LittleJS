# Pyret Integration Guide: High-Level Primitives → Game World

## 🎯 What We Have

### In `/pyret-lang`:
- ✅ **Standalone compiler**: `build/phase0/pyret.jarr` (27MB)
- ✅ **Runtime**: `build/phase0/pyret.js` (16MB)  
- ✅ **Web template**: `src/scripts/web-standalone-template.html`
- ✅ **Standard library**: `src/arr/trove/` with all primitives
- ✅ **Examples**: `examples/world/` - reactors, games, animations

### The Web IDE (code.pyret.org):
- Separate repository (not needed for embedding)
- We can build our own visual editor on top of the compiler

---

## 🎮 Core Pyret Primitives → Game World Mappings

### 1. **Reactors (Game Loop)** - PERFECT MATCH! 🎯

**What Pyret Has:**
```pyret
import big-bang as B

B.big-bang({x: 50, y: 50}, {
  to-draw: fun(state):
    # Render the state as an image
  end,
  on-tick: fun(state):
    # Update state each frame
  end,
  on-mouse: fun(state, event):
    # Handle mouse input
  end,
  on-key: fun(state, key):
    # Handle keyboard input
  end
})
```

**Maps DIRECTLY to LittleJS EngineObject:**

| Pyret Reactor | LittleJS | Physical Representation |
|---------------|----------|-------------------------|
| `init-world` | Constructor | Object spawns in world |
| `to-draw` | `render()` | Object's visual appearance |
| `on-tick` | `update()` | Object's behavior per frame |
| `on-mouse` | Mouse events | Click/drag interactions |
| `on-key` | Key events | Keyboard-triggered actions |
| State | `this.property` | Object's internal data |

**Example Mapping:**
```javascript
// Pyret reactor becomes a PyretObject in LittleJS
class PyretReactor extends EngineObject {
    constructor(pos, pyretState, pyretHandlers) {
        super(pos);
        this.state = pyretState;
        this.handlers = pyretHandlers;
    }
    
    update() {
        // Call Pyret's on-tick
        this.state = this.handlers.onTick(this.state);
    }
    
    render() {
        // Call Pyret's to-draw
        const image = this.handlers.toDraw(this.state);
        this.renderPyretImage(image);
    }
}
```

---

### 2. **Data Definitions** - Type Constructors as Factories

**Pyret Code:**
```pyret
data Color:
  | red
  | blue
  | green
  | rgb(r :: Number, g :: Number, b :: Number)
end

data BinaryTree:
  | leaf
  | node(value :: Number, left :: BinaryTree, right :: BinaryTree)
end
```

**Physical Representation:**

**Factory Buildings** (Constructors):
```
┌─────────────┐     ┌─────────────┐     ┌─────────────┐
│   [RED]     │     │   [BLUE]    │     │   [GREEN]   │
│  Factory    │     │  Factory    │     │  Factory    │
└─────────────┘     └─────────────┘     └─────────────┘
      ↓                   ↓                   ↓
  Creates red         Creates blue        Creates green
  color objects       color objects       color objects


┌──────────────────┐
│  RGB(r, g, b)    │  ← Takes 3 inputs (slots)
│  Custom Factory  │
└──────────────────┘
  ↓ ↓ ↓
  r g b (input chutes)
```

**In Game:**
- Drag blank object to factory
- Factory stamps it with type + data
- Object gains type-specific collision behavior
- **Visual**: Different colored glows for different types

---

### 3. **Pattern Matching** - Visual Branching

**Pyret Code:**
```pyret
fun tree-height(t :: BinaryTree) -> Number:
  cases (BinaryTree) t:
    | leaf => 0
    | node(v, left, right) => 
        1 + num-max(tree-height(left), tree-height(right))
  end
end
```

**Physical Representation:**

```
        ┌──────────────┐
        │ Input: tree  │
        └──────┬───────┘
               │
        ┌──────▼────────┐
        │  Type Check   │  ← Examines object type
        │   (cases)     │
        └──┬────────┬───┘
           │        │
    ┌──────▼──┐  ┌─▼──────┐
    │  leaf?  │  │ node?  │
    └──┬──────┘  └─┬──────┘
       │           │
    Return 0    Recurse & add 1
```

**Implementation:**
- Objects carry type tags (colors/shapes)
- Sorter machines route by type
- Each branch is a physical path
- **Can SEE the flow** of different object types

---

### 4. **Tables** - Grid-Based Data Structures

**Pyret Code:**
```pyret
import tables as T

animals = table: name, species, age
  row: "Spot", "dog", 5
  row: "Whiskers", "cat", 3
  row: "Tweety", "bird", 1
end

old-animals = animals.filter(lam(r): r.age > 2 end)
```

**Physical Representation:**

```
┌──────────────────────────────────┐
│  TABLE: animals                  │
├─────────┬──────────┬──────────────┤
│ name    │ species  │ age          │
├─────────┼──────────┼──────────────┤
│ [Spot]  │ [dog]    │ [5]          │  ← Physical row (connected objects)
├─────────┼──────────┼──────────────┤
│[Whiskers]│ [cat]   │ [3]          │
├─────────┼──────────┼──────────────┤
│[Tweety] │ [bird]   │ [1]          │
└─────────┴──────────┴──────────────┘
        │
        ▼
   ┌─────────────┐
   │  FILTER     │  ← Conveyor belt with condition
   │  age > 2    │
   └──┬──────────┘
      │
      ▼
   [Spot] [Whiskers]  (Tweety rejected)
```

**Implementation:**
- Table = Grid of connected physics objects
- Each cell is a game object
- Rows stay connected with physics joints
- Operations = Assembly line machines
  - `filter` = Sorter (rejects some rows)
  - `transform` = Modifier (changes values)
  - `build-column` = Factory (adds new column)

---

### 5. **Reducers** - Running Transformations

**Pyret Code:**
```pyret
import tables as T

running-sum :: T.Reducer<Number, Number, Number> = T.running-reduce(_ + _)

data = table: value
  row: 5
  row: 3
  row: 8
end

data.add-column("cumulative", running-sum.column("value"))
# Result: [5, 8, 16]
```

**Physical Representation:**

```
Input stream: 5 → 3 → 8

        ┌──────────┐
     ┌─►│ ADDER    │  State: 0
     │  │ (+)      │
     │  └────┬─────┘
     │       │
     │   Output: 5, State: 5
     │       │
     └───────┤
             ▼
        ┌──────────┐
     ┌─►│ ADDER    │  State: 5
     │  │ (+)      │
     │  └────┬─────┘
     │       │
     │   Output: 8, State: 8
     │       │
     └───────┤
             ▼
        ┌──────────┐
        │ ADDER    │  State: 8
        │ (+)      │
        └────┬─────┘
             │
        Output: 16
```

**Implementation:**
- Reducer = Stateful machine
- Processes stream of objects
- Emits transformed output
- Feedback loop maintains state
- **Visual**: Numbers floating through, accumulating

---

### 6. **Testing (`where` blocks)** - Verification Gates

**Pyret Code:**
```pyret
fun double(n :: Number) -> Number:
  n * 2
where:
  double(5) is 10
  double(0) is 0
  double(-3) is -6
end
```

**Physical Representation:**

```
        ┌──────────────┐
        │ double()     │  ← The function machine
        │ Input → n*2  │
        └──────┬───────┘
               │
        ┌──────▼────────────┐
        │  TEST GATE        │
        │                   │
        │  Input: 5         │
        │  Expected: 10     │  ← Shows expected output
        │  Actual: ???      │
        └──────┬────────────┘
               │
        ┌──────▼──────┐
        │ ✅ or ❌    │  ← Green/red light
        └─────────────┘
```

**Implementation:**
- Test = Gate object with expected output displayed
- Function output flows through gate
- Comparison happens visually
- **Green light** = test passes
- **Red light** = test fails (shows diff)
- Stack multiple gates = test suite

---

### 7. **Images** - Visual Primitives

**Pyret Code:**
```pyret
import image as I

circle = I.circle(50, "solid", "red")
rect = I.rectangle(100, 60, "outline", "blue")
combined = I.overlay(circle, rect)
```

**Physical Representation:**

```
┌──────────────┐       ┌──────────────┐
│   CIRCLE     │       │  RECTANGLE   │
│   (50, red)  │       │ (100x60, blue)│
└──────┬───────┘       └──────┬───────┘
       │                      │
       └──────────┬───────────┘
                  │
           ┌──────▼──────┐
           │   OVERLAY   │  ← Composition machine
           └──────┬──────┘
                  │
            [Final Image]
```

**Implementation:**
- Image constructors = Blueprint objects
- Immutable (copying on modification)
- Composition operations = Combiners
- **Can see** the image structure as connected objects
- Final image renders on canvas when "executed"

---

### 8. **Functions** - Machines with Input/Output

**Pyret Code:**
```pyret
fun fibonacci(n :: Number) -> Number:
  if n == 0:
    0
  else if n == 1:
    1
  else:
    fibonacci(n - 1) + fibonacci(n - 2)
  end
end
```

**Physical Representation:**

```
        ┌───────────────────┐
        │   FIBONACCI       │
        │                   │
        │   Input Chute     │  ← Drop number in
        └─────────┬─────────┘
                  │
        ┌─────────▼──────────┐
        │  Is n == 0?        │
        └──┬──────────────┬──┘
           │ yes          │ no
        Return 0    ┌─────▼──────┐
                    │ Is n == 1? │
                    └──┬───────┬─┘
                       │ yes   │ no
                   Return 1    │
                        ┌──────▼──────────┐
                        │  SPAWN TWO      │  ← Recursion!
                        │  fib machines   │
                        │  (n-1) (n-2)    │
                        └──┬──────────────┘
                           │
                        ┌──▼──────┐
                        │  ADDER  │
                        │  (+)    │
                        └──┬──────┘
                           │
                      Output Result
```

**Implementation:**
- Function = Machine building
- Input slots = Parameters
- Output chute = Return value
- Recursion = Machine spawns copies of itself
- **Watch it work** - marble run style
- Can **pause** and inspect intermediate values

---

## 🏗️ Embedding Strategy

### Phase 1: Pyret Runtime in Minigame System

```javascript
// Load Pyret compiler once
import '/pyret-lang/build/phase0/pyret.jarr';

class PyretMinigame extends Minigame {
    constructor(pyretSourceCode) {
        super(640, 480);
        
        // Compile Pyret → JavaScript
        this.compiled = window.pyret.compile(pyretSourceCode);
        this.runtime = window.pyret.makeRuntime();
        this.state = null;
    }
    
    init() {
        // Initialize reactor
        this.state = this.compiled.getInitialState();
    }
    
    update() {
        // Call Pyret's on-tick
        this.state = this.compiled.tick(this.runtime, this.state);
    }
    
    render(ctx) {
        // Call Pyret's to-draw
        const pyretImage = this.compiled.draw(this.runtime, this.state);
        this.renderPyretImageToCanvas(ctx, pyretImage);
    }
}
```

### Phase 2: Visual Pyret Editor in Game

```javascript
// PC object with Pyret code editor
class PyretEditorPC extends PCObject {
    constructor(pos) {
        super(pos, new PyretEditorMinigame());
    }
}

class PyretEditorMinigame extends Minigame {
    render(ctx) {
        // Render code editor
        this.renderCodeEditor(ctx);
        
        // Live preview on right
        if (this.compiled) {
            this.renderLivePreview(ctx);
        }
    }
}
```

### Phase 3: Physical Pyret - Objects ARE Code

```javascript
// Data constructor object
class PyretDataConstructor extends EngineObject {
    constructor(pos, typeName, fields) {
        super(pos);
        this.typeName = typeName;
        this.fields = fields; // [{name, type}]
    }
    
    // When object dropped on constructor
    onCollision(obj) {
        if (obj.isBlank()) {
            // Stamp object with this type
            obj.pyretType = this.typeName;
            obj.pyretData = this.createData();
            obj.color = this.typeColor;
        }
    }
}

// Pattern match sorter
class PyretCasesObject extends EngineObject {
    constructor(pos, branches) {
        super(pos);
        this.branches = branches; // [{type, output}]
    }
    
    update() {
        // Check input objects
        for (let obj of this.inputObjects) {
            const branch = this.branches.find(b => b.type === obj.pyretType);
            if (branch) {
                // Route to correct output
                obj.velocity = branch.output.direction;
            }
        }
    }
}
```

---

## 📊 Mapping Summary

| Pyret Feature | Game Representation | Physics Implementation |
|---------------|---------------------|------------------------|
| **Reactors** | Living objects | EngineObjects with state |
| **Data definitions** | Factory buildings | Constructor objects |
| **Pattern matching** | Sorting machines | Type-based routing |
| **Tables** | Grid structures | Connected object grids |
| **Reducers** | Stateful transformers | Feedback loop machines |
| **Tests** | Verification gates | Comparison objects |
| **Images** | Visual blueprints | Composition objects |
| **Functions** | Machines | Input→Process→Output |
| **Recursion** | Self-replication | Machines spawn copies |
| **Lists** | Conveyor belts | Linked physics objects |

---

## 🎯 Minimal Working Example

### 1. Simple Counter Reactor

**Pyret Code:**
```pyret
import big-bang as B
import image as I

B.big-bang(0, {
  to-draw: fun(n):
    I.text(tostring(n), 48, "black")
  end,
  on-key: fun(n, key):
    if key == "up":
      n + 1
    else if key == "down":
      n - 1
    else:
      n
    end
  end
})
```

**In Your Game:**
```javascript
// Create PC with counter program
const counterPC = new PCObject(
    vec2(0, 0),
    PyretMinigame.fromSource(`
        import big-bang as B
        import image as I
        
        B.big-bang(0, {
          to-draw: fun(n):
            I.text(tostring(n), 48, "black")
          end,
          on-key: fun(n, key):
            if key == "up": n + 1
            else if key == "down": n - 1
            else: n
            end
          end
        })
    `)
);
```

Double-click the PC → Fullscreen counter
- Press ↑ to increment
- Press ↓ to decrement
- See the number update

---

## 🚀 Implementation Checklist

### Week 1: Basic Embedding
- [ ] Load pyret.jarr in browser
- [ ] Create PyretMinigame class
- [ ] Compile simple Pyret program
- [ ] Render output to canvas
- [ ] Test with counter example

### Week 2: Reactor Integration  
- [ ] Map `big-bang` → EngineObject lifecycle
- [ ] Handle on-tick updates
- [ ] Handle on-key / on-mouse events
- [ ] Render Pyret images to canvas
- [ ] Test with game examples (UFO, 2048)

### Week 3: Data Visualization
- [ ] Render data definitions as factory objects
- [ ] Show pattern matching as branching paths
- [ ] Visualize function calls
- [ ] Display test results (green/red gates)

### Week 4: Tables & Advanced
- [ ] Render tables as grids
- [ ] Show filter/transform operations
- [ ] Visualize reducers with state
- [ ] Create visual programming palette

---

## 💡 Key Advantages of Pyret

### 1. **Pedagogical Design**
Every feature teaches a concept:
- Data-first thinking
- Type-driven development  
- Testing as documentation
- Functional composition

### 2. **Clean Semantics**
No JavaScript weirdness:
- No `this` confusion
- No type coercion
- No prototypes
- Explicit everything

### 3. **Visual Mapping**
Language designed for learning → Easy to visualize:
- Data flows through functions
- Pattern matching is branching
- Reducers are pipelines
- Tests are checkpoints

### 4. **Browser-Native**
Already runs in browser:
- No compilation step needed
- 27MB runtime is manageable
- Works in OffscreenCanvas
- Can import from CDN

---

## 🎨 Visual Programming Palette

### Draggable Elements:

```
┌─────────────────────────────────────┐
│  PYRET PROGRAMMING PALETTE          │
├─────────────────────────────────────┤
│                                     │
│  DATA TYPES:                        │
│  [●] Number  [●] String  [●] Boolean│
│  [●] List    [●] Table   [●] Image  │
│                                     │
│  CONSTRUCTORS:                      │
│  [Factory] Define Data Type         │
│  [Variant] Add Constructor          │
│                                     │
│  FUNCTIONS:                         │
│  [Machine] Create Function          │
│  [🔄] Recursive                     │
│  [→] Lambda                         │
│                                     │
│  CONTROL:                           │
│  [◆] If/Else                        │
│  [◇] Cases (Pattern Match)          │
│  [⚡] Each (Map)                     │
│  [∑] Fold (Reduce)                  │
│                                     │
│  TESTING:                           │
│  [✓] Test Gate                      │
│  [≡] Check Block                    │
│                                     │
│  REACTORS:                          │
│  [⚙] Big-Bang (Game Loop)           │
│  [👁] to-draw                        │
│  [⏱] on-tick                         │
│  [⌨] on-key                          │
│  [🖱] on-mouse                       │
└─────────────────────────────────────┘
```

---

## 🔥 Next Steps

1. **Test Pyret in Browser**
   ```bash
   cd pyret-lang
   npm install
   make
   # Try the standalone template
   ```

2. **Create Minimal Demo**
   - Load pyret.jarr
   - Compile "Hello World"
   - Render to canvas

3. **Build PyretMinigame**
   - Extend Minigame base class
   - Wire up reactor callbacks
   - Test with examples/world/ufo.arr

4. **Visual Editor** (Later)
   - Drag-and-drop blocks
   - Live code generation
   - Real-time preview

---

## 📚 Resources in Repository

- `/examples/world/` - Reactor examples (2048, boids, UFO)
- `/src/arr/trove/` - Standard library source
  - `reactor-events.arr` - Event system
  - `tables.arr` - Table operations
  - `image.arr` - Graphics primitives
- `/build/phase0/pyret.jarr` - Standalone compiler (27MB)
- `/src/scripts/web-standalone-template.html` - Browser template

---

**The magic:** Pyret's design philosophy aligns PERFECTLY with visual, explorable programming. Every language feature was designed to teach → Every feature can be visualized naturally.

🎯 **Start here:** Get `pyret.jarr` loading in your game, run a simple reactor, see it render. Then gradually add visual representations for each primitive.
