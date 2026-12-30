import ribera from './paintings/after-ribera.jpg'
import stuck from './paintings/von-stuck.jpg'
import zanchi from './paintings/zanchi.jpg'
import titian from './paintings/titian.jpg'

const paintings = [
  { src: ribera, position: '5%' },
  { src: stuck, position: '4%' },
  { src: zanchi, position: '32%' },
  { src: titian, position: '14%' },
]

// Choose once per local day, even when the calendar is browsing a different date.
export function dailyPainting(today: string) {
  const key = 'habit-calendar-painting'
  try {
    const [date, previous] = (localStorage.getItem(key) ?? '').split('/')
    const last = paintings[Number(previous)]
    if (date === today && last) return last
    const choices = paintings.filter((painting) => painting !== last)
    const pick = choices[Math.floor(Math.random() * choices.length)]
    localStorage.setItem(key, today + '/' + paintings.indexOf(pick))
    return pick
  } catch {
    // A blocked or full storage area should never prevent the calendar from opening.
    return paintings[Math.abs(Date.parse(today) / 86400000) % paintings.length]
  }
}
