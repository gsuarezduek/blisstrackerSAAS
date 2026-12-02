// La pantalla de conexión de YouTube linkea los YouTube ToS, la Google Privacy Policy
// y nuestra política (YouTube API Services Developer Policy III.A.1).
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { YouTubeTermsNote } from '../../components/marketing/YouTubeTab'

describe('YouTubeTermsNote', () => {
  it('linkea las tres políticas en una pestaña aparte', () => {
    render(<YouTubeTermsNote />)
    const hrefs = screen.getAllByRole('link').map(a => [a.getAttribute('href'), a.getAttribute('target')])
    expect(hrefs).toEqual([
      ['https://www.youtube.com/t/terms', '_blank'],
      ['https://policies.google.com/privacy', '_blank'],
      ['https://blisstracker.app/privacidad', '_blank'],
    ])
  })
})
