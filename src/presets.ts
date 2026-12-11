import type { CompilerStandard, LanguageId, OptimizationLevel, ResourceLimits } from '../shared/types.ts';

export interface CodePreset {
  id: string;
  label: string;
  description: string;
  language: LanguageId;
  standard?: CompilerStandard;
  optimization?: OptimizationLevel;
  code: string;
}

export interface LanguageMeta {
  id: LanguageId;
  label: string;
  filename: string;
  standards?: { value: CompilerStandard; label: string }[];
  defaultStandard: CompilerStandard;
}

export const LANGUAGES: LanguageMeta[] = [
  {
    id: 'c',
    label: 'C',
    filename: 'main.c',
    standards: [
      { value: 'c17', label: 'C17' },
      { value: 'c11', label: 'C11' },
      { value: 'c99', label: 'C99' },
    ],
    defaultStandard: 'c11',
  },
  {
    id: 'cpp',
    label: 'C++',
    filename: 'main.cpp',
    standards: [
      { value: 'c++20', label: 'C++20' },
      { value: 'c++17', label: 'C++17' },
      { value: 'c++14', label: 'C++14' },
    ],
    defaultStandard: 'c++17',
  },
  {
    id: 'python',
    label: 'Python',
    filename: 'main.py',
    defaultStandard: 'default',
  },
  {
    id: 'javascript',
    label: 'JavaScript',
    filename: 'main.mjs',
    defaultStandard: 'default',
  },
  {
    id: 'typescript',
    label: 'TypeScript',
    filename: 'main.ts',
    defaultStandard: 'default',
  },
  {
    id: 'bash',
    label: 'Bash',
    filename: 'main.sh',
    defaultStandard: 'default',
  },
];

export const DEFAULT_LIMITS: ResourceLimits = {
  cpuSeconds: 5,
  wallSeconds: 15,
  memoryMb: 256,
  fileSizeMb: 2,
  maxOutputKb: 512,
};

export const PRESETS: CodePreset[] = [
  {
    id: 'c-interactive-io',
    label: 'C: Interactive CLI & Heap Array',
    description: 'Reads live stdin interactively, allocates memory, and sorts with qsort.',
    language: 'c',
    standard: 'c11',
    optimization: '-O0',
    code: `#include <stdio.h>
#include <stdlib.h>

static int cmp_int(const void *a, const void *b) {
    int va = *(const int *)a;
    int vb = *(const int *)b;
    return (va > vb) - (va < vb);
}

int main(int argc, char *argv[]) {
    printf("C11 Sandbox Ready (argc=%d)\\n", argc);

    int n = 0;
    printf("How many numbers would you like to sort (1-20)? ");
    fflush(stdout);

    if (scanf("%d", &n) != 1 || n < 1 || n > 20) {
        fprintf(stderr, "Expected an integer between 1 and 20.\\n");
        return 1;
    }

    int *arr = malloc((size_t)n * sizeof(int));
    if (!arr) {
        perror("malloc");
        return 1;
    }

    printf("Enter %d integers separated by spaces: ", n);
    fflush(stdout);
    for (int i = 0; i < n; i++) {
        if (scanf("%d", &arr[i]) != 1) {
            fprintf(stderr, "Invalid integer at index %d.\\n", i);
            free(arr);
            return 1;
        }
    }

    qsort(arr, (size_t)n, sizeof(int), cmp_int);

    printf("\\nSorted output: ");
    for (int i = 0; i < n; i++) {
        printf("%d%s", arr[i], i + 1 < n ? ", " : "\\n");
    }

    free(arr);
    return 0;
}
`,
  },
  {
    id: 'c-hello-math',
    label: 'C: Primes & Timing',
    description: 'Sieve of Eratosthenes benchmark linked with -lm.',
    language: 'c',
    standard: 'c17',
    optimization: '-O2',
    code: `#include <math.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

int main(void) {
    const int limit = 100000;
    bool *is_prime = malloc((size_t)(limit + 1) * sizeof(bool));
    if (!is_prime) return 1;

    for (int i = 0; i <= limit; i++) is_prime[i] = true;
    is_prime[0] = is_prime[1] = false;

    clock_t t0 = clock();
    int bound = (int)sqrt((double)limit);
    for (int p = 2; p <= bound; p++) {
        if (is_prime[p]) {
            for (int m = p * p; m <= limit; m += p) {
                is_prime[m] = false;
            }
        }
    }

    int count = 0;
    int largest = 0;
    for (int i = 2; i <= limit; i++) {
        if (is_prime[i]) {
            count++;
            largest = i;
        }
    }
    double elapsed_ms = (double)(clock() - t0) * 1000.0 / CLOCKS_PER_SEC;

    printf("Primes up to %d: %d\\n", limit, count);
    printf("Largest prime: %d\\n", largest);
    printf("Compute time: %.3f ms\\n", elapsed_ms);

    free(is_prime);
    return 0;
}
`,
  },
  {
    id: 'c-syntax-errors',
    label: 'C: Syntax & Warning Diagnostics',
    description: 'Demonstrates inline compiler warnings and syntax error highlighting.',
    language: 'c',
    standard: 'c11',
    optimization: '-O0',
    code: `#include <stdio.h>

int main(void) {
    int unused_counter = 42;
    int value = "not_an_integer";

    printf("Value is %d\\n", undeclared_var)
    return 0;
}
`,
  },
  {
    id: 'c-resource-limit',
    label: 'C: Sandbox CPU Limit Test',
    description: 'Tests OS RLIMIT_CPU enforcement when a loop runs endlessly.',
    language: 'c',
    standard: 'c11',
    optimization: '-O0',
    code: `#include <stdio.h>

int main(void) {
    printf("Entering CPU-bound loop to verify sandbox resource limits...\\n");
    fflush(stdout);

    volatile unsigned long long counter = 0;
    while (1) {
        counter++;
    }
    return 0;
}
`,
  },
  {
    id: 'cpp-starter',
    label: 'C++: Modern C++20 Vectors & Interactive Prompt',
    description: 'Interactive C++20 program using std::vector and std::sort.',
    language: 'cpp',
    standard: 'c++20',
    optimization: '-O0',
    code: `#include <algorithm>
#include <iostream>
#include <string>
#include <vector>

int main() {
    std::cout << "Enter your name: " << std::flush;
    std::string name;
    if (!std::getline(std::cin, name) || name.empty()) {
        name = "Developer";
    }

    std::vector<int> values{42, 7, 19, 3, 28, 11};
    std::sort(values.begin(), values.end());

    std::cout << "Hello, " << name << "! Sorted vector: ";
    for (std::size_t i = 0; i < values.size(); ++i) {
        std::cout << values[i] << (i + 1 < values.size() ? " " : "\\n");
    }
    return 0;
}
`,
  },
  {
    id: 'python-starter',
    label: 'Python: Interactive REPL-Style Fibonacci',
    description: 'Interactive Python 3 script reading stdin and streaming output.',
    language: 'python',
    code: `def fib(n: int) -> list[int]:
    seq = [0, 1]
    while len(seq) < n:
        seq.append(seq[-1] + seq[-2])
    return seq[:n]

raw = input("Enter Fibonacci count (1-30): ").strip()
try:
    count = int(raw)
    if not 1 <= count <= 30:
        raise ValueError("Out of range")
    print(f"Sequence ({count}):", fib(count))
except ValueError as err:
    print(f"Invalid input: {err}")
`,
  },
  {
    id: 'js-starter',
    label: 'JavaScript: Async Stream & Readline',
    description: 'Node.js interactive stdin prompt with ANSI terminal output.',
    language: 'javascript',
    code: `import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

const rl = readline.createInterface({ input, output });
const name = (await rl.question('Enter a module name: ')).trim() || 'sandbox';
rl.close();

console.log(\`\\x1b[36mBuilding target:\\x1b[0m \${name}\`);
const squares = Array.from({ length: 6 }, (_, i) => (i + 1) ** 2);
console.log('Squares:', squares.join(', '));
`,
  },
  {
    id: 'ts-starter',
    label: 'TypeScript: Typed Runner & Diagnostics',
    description: 'Native Node.js TypeScript execution with type-stripped syntax.',
    language: 'typescript',
    code: `interface BenchmarkResult {
  name: string;
  samples: number[];
  mean: number;
}

function summarize(name: string, samples: number[]): BenchmarkResult {
  const total = samples.reduce((acc, v) => acc + v, 0);
  return {
    name,
    samples,
    mean: Number((total / samples.length).toFixed(2)),
  };
}

const report = summarize('Latency (ms)', [12.4, 11.8, 13.1, 12.0]);
console.log(JSON.stringify(report, null, 2));
`,
  },
  {
    id: 'bash-starter',
    label: 'Bash: Sandbox Environment Inspection',
    description: 'Verifies isolated working directory, ulimits, and interactive read.',
    language: 'bash',
    code: `echo "Sandbox working directory: $(pwd)"
echo "User limits:"
ulimit -t -v -f
read -r -p "Enter a message to echo: " msg
echo "Echo: \${msg:-<empty>}"
`,
  },
];
