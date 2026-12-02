// "From other devices" on Setup → Access says what is so: this computer only, an address in
// use, or one that is saved and left aside.
import type { ServiceCard } from '@bazilion/api-types'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { OtherDevicesCard } from '../src/components/setup/OtherDevicesCard.tsx'

function card(address: string, inUse: boolean, macApp = false): string {
  const settings: ServiceCard = {
    id: 'gateway',
    displayName: 'Address for other devices',
    fields: [
      {
        envVar: 'BAZILION_PUBLIC_ORIGIN',
        kind: 'config',
        label: 'Address for other devices',
        input: { type: 'text' },
        set: address !== '',
        value: address,
        effective: address,
      },
    ],
  }
  return renderToStaticMarkup(
    createElement(OtherDevicesCard, {
      settings,
      inUse,
      localAddress: 'http://127.0.0.1:22945',
      macApp,
      justSaved: false,
      onSaved: async () => {},
    }),
  )
}

test('without an address the card says this computer only, and what to run', () => {
  const html = card('', false)
  expect(html).toContain('This computer only')
  expect(html).toContain('tailscale serve --bg --https=443 http://127.0.0.1:22945')
  expect(html).not.toContain('Not in use')
})

test("with Tailscale's Mac app the command is the one inside it, which a shell has no name for", () => {
  expect(card('', false, true)).toContain(
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg --https=443 http://127.0.0.1:22945',
  )
})

test('an address Bazilion answers at reads On', () => {
  const html = card('https://bazilion.example.ts.net', true)
  expect(html).toContain('>On<')
  expect(html).toContain('https://bazilion.example.ts.net')
  expect(html).not.toContain('Not in use')
  expect(html).not.toContain('This computer only')
})

test('an address that is saved and left aside does not read On', () => {
  const html = card('https://bazilion.example.ts.net', false)
  expect(html).toContain('Not in use')
  expect(html).toContain('Bazilion does not answer at it')
  expect(html).toContain('BAZILION_HOST')
  expect(html).not.toContain('>On<')
})
