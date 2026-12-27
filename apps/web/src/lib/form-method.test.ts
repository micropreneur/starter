import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../../../../', import.meta.url))
const skippedDirectories = new Set(['dist', 'node_modules', 'public'])

// Searches whose values belong in the address. Never add a form that holds anything private.
const searchForms = new Set(['apps/web/src/routes/app.registry.index.tsx'])

const unreadable = 'must be written as <form> so this test can check it'

type JsxTag = ts.JsxOpeningElement | ts.JsxSelfClosingElement

/** Lists forms that could put their fields in the page address before scripts load. */
function findUnsafeForms(file: string, code: string): string[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const problems: string[] = []
  const report = (node: ts.Node, problem: string) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
    problems.push(`${file}:${line + 1} ${problem}`)
  }

  const attribute = (tag: JsxTag, name: string) =>
    tag.attributes.properties.findLast(
      (property): property is ts.JsxAttribute =>
        ts.isJsxAttribute(property) && property.name.getText(source) === name,
    )

  function checkForm(tag: JsxTag) {
    const method = attribute(tag, 'method')
    const values = method ? stringValues(method) : []
    if (searchForms.has(file) && values.join() === 'get') return
    if (!method || values.length === 0 || values.some((value) => value !== 'post')) {
      report(tag, 'needs method="post"')
      return
    }
    const { properties } = tag.attributes
    if (properties.slice(properties.indexOf(method)).some(ts.isJsxSpreadAttribute)) {
      report(tag, 'needs method after the spread, which could replace it')
    }
    if (!file.startsWith('apps/web/')) return
    const buttons = submitButtons(tag.parent)
    if (
      buttons.length === 0 ||
      buttons.some(
        (button) => !attribute(button, 'disabled')?.getText(source).includes('!hydrated'),
      )
    ) {
      report(tag, 'needs its submit button disabled until useHydrated() is true')
    }
  }

  function submitButtons(form: ts.Node): JsxTag[] {
    const buttons: JsxTag[] = []
    const visit = (node: ts.Node) => {
      if (isJsxTag(node)) {
        const type = attribute(node, 'type')
        // A plain button without a type submits its form.
        const submits = type
          ? stringValues(type).some((value) => ['image', 'submit', 'unknown'].includes(value))
          : node.tagName.getText(source) === 'button'
        if (submits) buttons.push(node)
      }
      ts.forEachChild(node, visit)
    }
    visit(form)
    return buttons
  }

  function visit(node: ts.Node) {
    if (isJsxTag(node)) {
      if (node.tagName.getText(source) === 'form') checkForm(node)
      if (attribute(node, 'formMethod')) report(node, 'must not override the method of its form')
      if (node.tagName.getText(source).endsWith('.Form')) report(node, unreadable)
    } else if (
      // <Tag>, as="form" and createElement('form') all start from this string. Types do not.
      (ts.isStringLiteralLike(node) &&
        node.text === 'form' &&
        !ts.isLiteralTypeNode(node.parent)) ||
      // Library forms, such as the one in Base UI.
      ((ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) &&
        (node.propertyName ?? node.name).text === 'Form')
    ) {
      report(node, unreadable)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return problems
}

function isJsxTag(node: ts.Node): node is JsxTag {
  return ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)
}

/** Every string the attribute can evaluate to. Anything else, including undefined, is "unknown". */
function stringValues(attribute: ts.JsxAttribute): string[] {
  const values: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node)) values.push(node.text.toLowerCase())
    else if (ts.isConditionalExpression(node)) {
      // React sets the method itself when the form's action is a function.
      const functionAction = /^typeof (\w+\.)?action === 'function'$/.test(node.condition.getText())
      if (!functionAction || node.whenTrue.getText() !== 'undefined') visit(node.whenTrue)
      visit(node.whenFalse)
    } else if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) {
      if (node.expression) visit(node.expression)
    } else values.push('unknown')
  }
  if (attribute.initializer) visit(attribute.initializer)
  return values
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      return skippedDirectories.has(entry.name) || entry.name.startsWith('.')
        ? []
        : sourceFiles(path)
    }
    return /\.[jt]sx?$/.test(entry.name) && !/\.test\.[jt]sx?$/.test(entry.name) ? [path] : []
  })
}

describe('forms submitted before scripts load', () => {
  it('never put their fields in the page address', () => {
    const files = ['apps', 'packages'].flatMap((name) => sourceFiles(join(root, name)))
    const sources = files.map((path) => ({
      code: readFileSync(path, 'utf8'),
      file: relative(root, path).replaceAll('\\', '/'),
    }))
    // Guards against a scan that quietly stops finding the forms.
    const withForms = sources.filter(({ code }) => /<form[\s>]/.test(code)).map(({ file }) => file)
    expect(withForms).toEqual(
      expect.arrayContaining([
        'apps/web/src/components/auth-forms.tsx',
        'packages/elements/registry/free/auth-card/auth-card.tsx',
        'packages/elements/src/auth-card.tsx',
        ...searchForms,
      ]),
    )
    expect(sources.flatMap(({ code, file }) => findUnsafeForms(file, code))).toEqual([])
  })

  it.each([
    ['no method', '<form onSubmit={save} />', 'needs method="post"'],
    ['a GET method', '<form method="get" />', 'needs method="post"'],
    ['a method it cannot read', '<form method={method} />', 'needs method="post"'],
    ['a possible GET', '<form method={a ? "post" : "get"} />', 'needs method="post"'],
    [
      'a possibly missing method',
      '<form method={a ? undefined : "post"} />',
      'needs method="post"',
    ],
    ['a later spread', '<form method="post" {...props} />', 'after the spread'],
    ['a button that changes it', '<button formMethod="get" />', 'must not override'],
    ['createElement', 'createElement("form", { method: "post" })', 'must be written as <form>'],
    ['an as prop', '<Card as="form" method="post" />', 'must be written as <form>'],
    ['a tag constant', 'const Tag = "form"', 'must be written as <form>'],
    [
      'a Base UI import',
      'import { Form as F } from "@base-ui/react/form"',
      'must be written as <form>',
    ],
    ['a namespaced library form', '<Base.Form method="post" />', 'must be written as <form>'],
  ])('reports a form with %s', (_name, code, problem) => {
    expect(findUnsafeForms('packages/example/src/example.tsx', code)).toEqual([
      expect.stringContaining(problem),
    ])
  })

  it.each([
    ['is always enabled', '<Button type="submit" />'],
    ['ignores loading scripts', '<Button disabled={pending} type="submit" />'],
    ['is missing', ''],
    [
      'has an untyped button beside it',
      '<Button disabled={!hydrated} type="submit" /><button>Go</button>',
    ],
  ])('reports a page form whose submit button %s', (_name, button) => {
    expect(
      findUnsafeForms('apps/web/src/example.tsx', `<form method="post">${button}</form>`),
    ).toEqual([expect.stringContaining('disabled until useHydrated()')])
  })
})
