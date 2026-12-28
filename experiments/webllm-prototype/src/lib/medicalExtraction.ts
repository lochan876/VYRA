export interface ExtractedMeasurement {
  metric_id: string
  canonical_name: string
  raw_label: string
  raw_value: string
  numeric_value: number
  unit: string
  normalized_unit: string
  source_excerpt: string
  line_number: number
  test_description: string
  unit_description: string
}

export interface UnreportedItem {
  label: string
  reason: string
  source_excerpt: string
  line_number: number
}

export interface TerminologyEntry {
  term: string
  category: 'test' | 'unit' | 'report_term'
  explanation: string
}

export interface DeterministicExtractionResult {
  measurements: ExtractedMeasurement[]
  unreported_items: UnreportedItem[]
  ignored_metadata_lines: string[]
  terminology: TerminologyEntry[]
  has_measurements: boolean
}

interface LabDefinition {
  metric_id: string
  canonical_name: string
  aliases: readonly string[]
  allowed_units: readonly string[]
  what_it_measures: string
}

/**
 * Context-safe, specimen-agnostic unit definitions shared across tests so a unit
 * appearing under multiple tests never assumes a specific specimen type or analyte.
 */
const GENERIC_UNIT_DESCRIPTIONS: Readonly<Record<string, string>> = {
  'g/dl':
    'Grams per deciliter, a unit of mass concentration equal to grams per 100 milliliters of specimen.',
  'g/l':
    'Grams per liter, a unit of mass concentration equal to grams per liter of specimen.',
  'mg/dl':
    'Milligrams per deciliter, a unit of mass concentration equal to milligrams per 100 milliliters of specimen.',
  'mmol/l':
    'Millimoles per liter, a unit of molar concentration equal to millimoles per liter of specimen.',
  'umol/l':
    'Micromoles per liter, a unit of molar concentration equal to micromoles per liter of specimen.',
  'mmol/mol':
    'Millimoles per mole, expressing a molar ratio between a measured component and a reference substance.',
  'meq/l':
    'Milliequivalents per liter, a unit of ionic concentration per liter of specimen.',
  '%': 'Percentage, expressing a proportion out of 100.',
  'l/l': 'Liters per liter, expressing a dimensionless volume fraction.',
  fl: 'Femtoliters, a metric unit of volume equal to 10^-15 liters.',
  'cells/ul':
    'Counted cells or cellular elements per microliter of specimen.',
  '10^3/ul':
    'Thousands of counted cells or cellular elements per microliter of specimen.',
  'x10^3/ul':
    'Thousands of counted cells or cellular elements per microliter of specimen.',
  'k/ul':
    'Thousands of counted cells or cellular elements per microliter of specimen.',
  'x10^9/l':
    'Billions (10^9) of counted cells or cellular elements per liter of specimen (numerically equivalent to thousands per microliter).',
  '10^9/l':
    'Billions (10^9) of counted cells or cellular elements per liter of specimen (numerically equivalent to thousands per microliter).',
  '/ul': 'Count per microliter of specimen.',
  '/cumm':
    'Count per cubic millimeter of specimen (equivalent to per microliter).',
  'cells/cumm':
    'Counted cells or cellular elements per cubic millimeter of specimen (equivalent to per microliter).',
  '10^6/ul':
    'Millions of counted cells or cellular elements per microliter of specimen.',
  'x10^6/ul':
    'Millions of counted cells or cellular elements per microliter of specimen.',
  'm/ul':
    'Millions of counted cells or cellular elements per microliter of specimen.',
  'mill/ul':
    'Millions of counted cells or cellular elements per microliter of specimen.',
  'x10^12/l':
    'Trillions (10^12) of counted cells or cellular elements per liter of specimen (numerically equivalent to millions per microliter).',
  '10^12/l':
    'Trillions (10^12) of counted cells or cellular elements per liter of specimen (numerically equivalent to millions per microliter).',
  'mill/cumm':
    'Millions of counted cells or cellular elements per cubic millimeter of specimen.',
  'miu/l':
    'Milli-international units per liter of specimen, measuring biological activity concentration.',
  'uiu/ml':
    'Micro-international units per milliliter of specimen (numerically equivalent to mIU/L).',
}

const LAB_DEFINITIONS: readonly LabDefinition[] = [
  {
    metric_id: 'hemoglobin',
    canonical_name: 'Haemoglobin',
    aliases: ['haemoglobin', 'hemoglobin', 'hb', 'hgb'],
    allowed_units: ['g/dl', 'g/l', 'mmol/l'],
    what_it_measures:
      'A protein in red blood cells that carries oxygen from the lungs to tissues throughout the body.',
  },
  {
    metric_id: 'wbc',
    canonical_name: 'White blood cell count',
    aliases: [
      'white blood cell count',
      'white blood cells',
      'wbc',
      'wbc count',
      'leukocytes',
      'leucocytes',
      'tlc',
      'total leukocyte count',
      'leu',
    ],
    allowed_units: [
      'cells/ul',
      '10^3/ul',
      'x10^3/ul',
      'k/ul',
      'x10^9/l',
      '10^9/l',
      '/ul',
      '/cumm',
      'cells/cumm',
    ],
    what_it_measures:
      'The number of white blood cells (leukocytes) in a sample; these cells are part of the immune system.',
  },
  {
    metric_id: 'rbc',
    canonical_name: 'Red blood cell count',
    aliases: [
      'red blood cell count',
      'red blood cells',
      'rbc',
      'rbc count',
      'erythrocytes',
    ],
    allowed_units: [
      'cells/ul',
      '10^6/ul',
      'x10^6/ul',
      'm/ul',
      'mill/ul',
      'x10^12/l',
      '10^12/l',
      'mill/cumm',
    ],
    what_it_measures:
      'The number of red blood cells (erythrocytes) in a sample; red blood cells transport oxygen.',
  },
  {
    metric_id: 'platelets',
    canonical_name: 'Platelet count',
    aliases: ['platelet count', 'platelets', 'plt', 'thrombocytes'],
    allowed_units: [
      'cells/ul',
      '10^3/ul',
      'x10^3/ul',
      'k/ul',
      'x10^9/l',
      '10^9/l',
      '/ul',
      '/cumm',
      'cells/cumm',
    ],
    what_it_measures:
      'The number of platelets (thrombocytes) in a sample; platelets are cell fragments involved in blood clotting.',
  },
  {
    metric_id: 'glucose',
    canonical_name: 'Glucose',
    aliases: [
      'glucose',
      'blood glucose',
      'fasting glucose',
      'fasting blood glucose',
      'random glucose',
      'random blood glucose',
      'fbs',
      'rbg',
    ],
    allowed_units: ['mg/dl', 'mmol/l'],
    what_it_measures:
      'The concentration of glucose (a primary sugar used for cellular energy) in the measured specimen at the time of sampling.',
  },
  {
    metric_id: 'hematocrit',
    canonical_name: 'Hematocrit',
    aliases: ['hematocrit', 'haematocrit', 'hct', 'pcv', 'packed cell volume'],
    allowed_units: ['%', 'l/l'],
    what_it_measures:
      'The proportion of total blood volume occupied by red blood cells.',
  },
  {
    metric_id: 'creatinine',
    canonical_name: 'Creatinine',
    aliases: ['creatinine', 'serum creatinine', 'creat', 'scr'],
    allowed_units: ['mg/dl', 'umol/l'],
    what_it_measures:
      'A chemical waste product generated from muscle metabolism that is filtered by the kidneys.',
  },
  {
    metric_id: 'hba1c',
    canonical_name: 'HbA1c',
    aliases: [
      'hba1c',
      'a1c',
      'glycated haemoglobin',
      'glycated hemoglobin',
      'glycosylated hemoglobin',
    ],
    allowed_units: ['%', 'mmol/mol'],
    what_it_measures:
      'The proportion of haemoglobin molecules bound to glucose, reflecting average blood glucose over approximately 2 to 3 months.',
  },
  {
    metric_id: 'mcv',
    canonical_name: 'Mean corpuscular volume',
    aliases: ['mcv', 'mean corpuscular volume', 'mean cell volume'],
    allowed_units: ['fl'],
    what_it_measures: 'The average volume (size) of individual red blood cells.',
  },
  {
    metric_id: 'sodium',
    canonical_name: 'Sodium',
    aliases: ['sodium', 'serum sodium', 'na+'],
    allowed_units: ['mmol/l', 'meq/l'],
    what_it_measures:
      'An electrolyte involved in fluid balance, nerve signaling, and muscle function.',
  },
  {
    metric_id: 'potassium',
    canonical_name: 'Potassium',
    aliases: ['potassium', 'serum potassium', 'k+'],
    allowed_units: ['mmol/l', 'meq/l'],
    what_it_measures:
      'An electrolyte involved in nerve signaling, muscle contraction, and cellular function.',
  },
  {
    metric_id: 'tsh',
    canonical_name: 'Thyroid-stimulating hormone',
    aliases: [
      'tsh',
      'thyroid stimulating hormone',
      'thyroid-stimulating hormone',
    ],
    allowed_units: ['miu/l', 'uiu/ml'],
    what_it_measures:
      'A hormone produced by the pituitary gland that regulates hormone production by the thyroid gland.',
  },
]

const COMMON_REPORT_TERMS: readonly {
  pattern: RegExp
  term: string
  explanation: string
}[] = [
  {
    pattern: /\bcbc\b|complete blood count/i,
    term: 'CBC (Complete Blood Count)',
    explanation:
      'A standard blood panel that measures cellular components of blood, such as red blood cells, white blood cells, haemoglobin, and platelets.',
  },
  {
    pattern: /\bfasting\b|\bfbs\b/i,
    term: 'Fasting sample',
    explanation:
      'A specimen collected after abstaining from food and caloric beverages for a specified period.',
  },
  {
    pattern: /\bserum\b/i,
    term: 'Serum',
    explanation:
      'The clear liquid portion of blood remaining after blood cells and clotting factors are separated.',
  },
  {
    pattern: /\b(not reported|pending|not available|not done)\b/i,
    term: 'Unreported / Pending result',
    explanation:
      'Indicates a listed laboratory field had no numeric measurement recorded in the supplied text.',
  },
]

const METADATA_PREFIXES: readonly string[] = [
  'patient id',
  'patient name',
  'mrn',
  'medical record',
  'report date',
  'collection date',
  'sample date',
  'date of birth',
  'dob',
  'encounter id',
  'order id',
  'specimen id',
  'lab id',
  'age',
  'sex',
  'gender',
]

const MISSING_VALUE_MARKERS: readonly string[] = [
  'not reported',
  'not available',
  'n/a',
  'na',
  'pending',
  'missing',
  'none',
  'unknown',
  'not done',
  '-',
  '--',
]

const VALID_NUMBER_PATTERN = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/

function normalizeForMatch(input: string): string {
  return input.toLowerCase().replace(/\s+/g, ' ').trim()
}

/**
 * Normalizes scientific symbols and spacing for strict whitelist comparison
 * without mutating the original source excerpt or displayed unit.
 */
export function normalizeUnit(rawUnit: string): string {
  return rawUnit
    .trim()
    .replace(/\u00c2\u00b5/g, 'u') // Recover UTF-8 mojibake for micro sign (Âµ)
    .replace(/[\u00b5\u03bc]/g, 'u') // Micro sign (µ) and Greek small letter mu (μ)
    .replace(/\u00d7/g, 'x') // Multiplication sign (×)
    .replace(/\u00b3/g, '^3') // Superscript 3 (³)
    .replace(/\u2076/g, '^6') // Superscript 6 (⁶)
    .replace(/\u2079/g, '^9') // Superscript 9 (⁹)
    .replace(/\u00b9\u00b2/g, '^12') // Superscript 12 (¹²)
    .toLowerCase()
    .replace(/\s*\/\s*/g, '/')
    .replace(/\s*\^\s*/g, '^')
    .replace(/\s*x\s*/g, 'x')
    .replace(/\s+/g, ' ')
    .trim()
}

export function buildExpectedFindingExplanation(
  measurement: ExtractedMeasurement
): string {
  return `Extracted verbatim from line ${measurement.line_number} as ${measurement.raw_value} ${measurement.unit}.`
}

export function buildExpectedSummary(
  extraction: DeterministicExtractionResult
): string {
  if (!extraction.has_measurements) {
    return 'No recognized laboratory measurements were extracted from the source text.'
  }

  const labels = extraction.measurements
    .map((m) => `${m.canonical_name} (${m.raw_value} ${m.unit})`)
    .join(', ')

  let summary = `Extracted ${extraction.measurements.length} verified laboratory measurement(s): ${labels}.`
  if (extraction.unreported_items.length > 0) {
    summary += ` ${extraction.unreported_items.length} listed item(s) had missing or unsupported values.`
  }
  return summary
}

/**
 * Preserves item.source_excerpt verbatim without trimming.
 */
export function buildExpectedUncertaintyForItem(item: UnreportedItem): string {
  return `Line ${item.line_number} (${item.label}): ${item.reason} Excerpt: "${item.source_excerpt}"`
}

export function buildExpectedUncertainties(
  extraction: DeterministicExtractionResult
): string[] {
  const uncertainties: string[] = []
  if (!extraction.has_measurements) {
    uncertainties.push(
      'No recognized laboratory measurements were identified in the source text.'
    )
  }
  for (const item of extraction.unreported_items) {
    uncertainties.push(buildExpectedUncertaintyForItem(item))
  }
  return uncertainties
}

function isMetadataLine(normalizedLine: string): boolean {
  if (
    METADATA_PREFIXES.some(
      (prefix) =>
        normalizedLine.startsWith(`${prefix}:`) ||
        normalizedLine.startsWith(`${prefix} `)
    )
  ) {
    return true
  }
  return /^\d{4}[-/]\d{2}[-/]\d{2}$/.test(normalizedLine)
}

function isMissingValueText(tail: string): boolean {
  const cleaned = normalizeForMatch(tail).replace(
    /^[:\-\u2013\u2014]+\s*/,
    ''
  )
  if (!cleaned) {
    return true
  }
  return MISSING_VALUE_MARKERS.includes(cleaned)
}

function splitLabelAndRemainder(
  line: string
): { labelPart: string; remainder: string } | null {
  const colonIndex = line.indexOf(':')
  if (colonIndex !== -1) {
    return {
      labelPart: line.slice(0, colonIndex).trim(),
      remainder: line.slice(colonIndex + 1).trim(),
    }
  }

  const dashMatch = line.match(
    /^([A-Za-z][A-Za-z0-9 ()/%+.-]{1,45}?)\s+[-\u2013\u2014]\s+(.+)$/
  )
  if (dashMatch) {
    return {
      labelPart: dashMatch[1].trim(),
      remainder: dashMatch[2].trim(),
    }
  }

  const multiSpaceMatch = line.match(
    /^([A-Za-z][A-Za-z0-9 ()/%+.-]{1,45}?)\s{2,}(.+)$/
  )
  if (multiSpaceMatch) {
    return {
      labelPart: multiSpaceMatch[1].trim(),
      remainder: multiSpaceMatch[2].trim(),
    }
  }

  const singleSpaceMatch = line.match(
    /^([A-Za-z][A-Za-z0-9 ()/%+.-]{1,45}?)\s+([\d,]+(?:\.\d+)?(?:\s+\S+.*)?)$/
  )
  if (singleSpaceMatch) {
    return {
      labelPart: singleSpaceMatch[1].trim(),
      remainder: singleSpaceMatch[2].trim(),
    }
  }

  return null
}

function matchLabDefinition(labelPart: string): LabDefinition | null {
  const normalizedLabel = normalizeForMatch(labelPart)
  if (!normalizedLabel) {
    return null
  }

  for (const definition of LAB_DEFINITIONS) {
    for (const alias of definition.aliases) {
      if (
        normalizedLabel === alias ||
        normalizedLabel.startsWith(`${alias} (`)
      ) {
        return definition
      }
    }
  }

  return null
}

function extractValueAndUnit(
  remainder: string,
  allowedUnits: readonly string[]
): {
  rawValue: string
  numericValue: number
  unit: string
  normalizedUnit: string
} | null {
  const valueMatch = remainder.match(/^([\d,]+(?:\.\d+)?)\s*(.*)$/)
  if (!valueMatch) {
    return null
  }

  const rawValue = valueMatch[1].trim()
  if (!VALID_NUMBER_PATTERN.test(rawValue)) {
    return null
  }

  const numericValue = Number(rawValue.replace(/,/g, ''))
  if (!Number.isFinite(numericValue)) {
    return null
  }

  const rawUnit = valueMatch[2].trim()
  if (!rawUnit) {
    return null
  }

  const normalizedUnit = normalizeUnit(rawUnit)
  if (!allowedUnits.includes(normalizedUnit)) {
    return null
  }

  return {
    rawValue,
    numericValue,
    unit: rawUnit,
    normalizedUnit,
  }
}

function buildTerminologyList(
  sourceText: string,
  measurements: readonly ExtractedMeasurement[],
  unreportedItems: readonly UnreportedItem[]
): TerminologyEntry[] {
  const entries: TerminologyEntry[] = []
  const seenTerms = new Set<string>()

  const addEntry = (entry: TerminologyEntry) => {
    const key = entry.term.trim().toLowerCase()
    if (!seenTerms.has(key)) {
      seenTerms.add(key)
      entries.push(entry)
    }
  }

  for (const m of measurements) {
    addEntry({
      term: m.canonical_name,
      category: 'test',
      explanation: m.test_description,
    })
    addEntry({
      term: m.unit,
      category: 'unit',
      explanation: m.unit_description,
    })
  }

  for (const item of unreportedItems) {
    const def = matchLabDefinition(item.label)
    if (def) {
      addEntry({
        term: def.canonical_name,
        category: 'test',
        explanation: def.what_it_measures,
      })
    }
  }

  for (const reportTerm of COMMON_REPORT_TERMS) {
    if (reportTerm.pattern.test(sourceText)) {
      addEntry({
        term: reportTerm.term,
        category: 'report_term',
        explanation: reportTerm.explanation,
      })
    }
  }

  return entries
}

export function extractMedicalMeasurements(
  sourceText: string
): DeterministicExtractionResult {
  const rawLines = sourceText.split(/\r?\n/)
  const measurements: ExtractedMeasurement[] = []
  const unreported_items: UnreportedItem[] = []
  const ignored_metadata_lines: string[] = []

  rawLines.forEach((rawLine, index) => {
    const trimmed = rawLine.trim()
    if (!trimmed) {
      return
    }

    const lineNumber = index + 1
    const normalizedLine = normalizeForMatch(trimmed)

    if (isMetadataLine(normalizedLine)) {
      ignored_metadata_lines.push(rawLine)
      return
    }

    const split = splitLabelAndRemainder(trimmed)
    if (!split) {
      return
    }

    const definition = matchLabDefinition(split.labelPart)
    if (!definition) {
      return
    }

    if (isMissingValueText(split.remainder)) {
      unreported_items.push({
        label: definition.canonical_name,
        reason: 'Measurement listed without a numeric value.',
        source_excerpt: rawLine,
        line_number: lineNumber,
      })
      return
    }

    const parsed = extractValueAndUnit(split.remainder, definition.allowed_units)
    if (!parsed) {
      unreported_items.push({
        label: definition.canonical_name,
        reason: 'Measurement has an unrecognized or unsupported value/unit format.',
        source_excerpt: rawLine,
        line_number: lineNumber,
      })
      return
    }

    const unitDescription =
      GENERIC_UNIT_DESCRIPTIONS[parsed.normalizedUnit] ??
      `Standard laboratory reporting unit (${parsed.unit}).`

    measurements.push({
      metric_id: definition.metric_id,
      canonical_name: definition.canonical_name,
      raw_label: split.labelPart,
      raw_value: parsed.rawValue,
      numeric_value: parsed.numericValue,
      unit: parsed.unit,
      normalized_unit: parsed.normalizedUnit,
      source_excerpt: rawLine,
      line_number: lineNumber,
      test_description: definition.what_it_measures,
      unit_description: unitDescription,
    })
  })

  const terminology = buildTerminologyList(
    sourceText,
    measurements,
    unreported_items
  )

  return {
    measurements,
    unreported_items,
    ignored_metadata_lines,
    terminology,
    has_measurements: measurements.length > 0,
  }
}

export function formatExtractionForPrompt(
  result: DeterministicExtractionResult
): string {
  return JSON.stringify(
    {
      expected_summary: buildExpectedSummary(result),
      verified_measurements: result.measurements.map((m) => ({
        label: m.canonical_name,
        value: m.raw_value,
        unit: m.unit,
        explanation: buildExpectedFindingExplanation(m),
        source_excerpt: m.source_excerpt,
        line_number: m.line_number,
      })),
      expected_uncertainties: buildExpectedUncertainties(result),
      verified_terminology_reference: result.terminology.map((t) => ({
        term: t.term,
        category: t.category,
        explanation: t.explanation,
      })),
    },
    null,
    2
  )
}