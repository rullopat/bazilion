import { expect, test } from 'vitest'
import { deviceLabel, keyBytes, sameKey } from '../src/lib/device-notifications'

const UA = {
  iphoneApp:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  ipadSafari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  androidChrome:
    'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  macChrome:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  windowsEdge:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  linuxFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  samsung:
    'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
}

test('a device is listed by its browser and its system', () => {
  expect(deviceLabel(UA.iphoneApp, 5, true)).toBe('Bazilion app on iPhone')
  // An iPad calls itself a Mac; its touch screen tells them apart.
  expect(deviceLabel(UA.ipadSafari, 5, false)).toBe('Safari on iPad')
  expect(deviceLabel(UA.ipadSafari, 0, false)).toBe('Safari on Mac')
  expect(deviceLabel(UA.androidChrome, 5, false)).toBe('Chrome on Android')
  expect(deviceLabel(UA.androidChrome, 5, true)).toBe('Bazilion app on Android')
  expect(deviceLabel(UA.macChrome, 0, false)).toBe('Chrome on Mac')
  expect(deviceLabel(UA.windowsEdge, 0, false)).toBe('Edge on Windows')
  expect(deviceLabel(UA.linuxFirefox, 0, false)).toBe('Firefox on Linux')
  expect(deviceLabel(UA.samsung, 5, false)).toBe('Samsung Internet on Android')
  expect(deviceLabel('something else', 0, false)).toBe('A browser')
})

test('a subscription made with another key is told apart', () => {
  const key =
    'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8'
  const other =
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'
  const bytes = keyBytes(key)
  expect(bytes).toHaveLength(65)
  expect(bytes[0]).toBe(4)
  expect(sameKey(bytes.buffer, key)).toBe(true)
  expect(sameKey(bytes.buffer, other)).toBe(false)
  expect(sameKey(bytes.buffer.slice(0, 64), key)).toBe(false)
  expect(sameKey(null, key)).toBe(false)
})
