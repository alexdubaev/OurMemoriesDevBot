import { photoBookLayout } from '@web-app-demo/contracts'
import { Typography } from '@/components/typography'

import { formatNames, formatLabel, type Format } from './preview'

export function BookFormat({ value = 'square', change, disabled }: {
  value?: Format; change: (format: Format) => void; disabled?: boolean
}) {
  return <div className="book-formats" role="group" aria-label="Формат книги">
    {(Object.keys(formatNames) as Format[]).map(format => {
      const { width, height } = photoBookLayout.formats[format]
      return <button type="button" key={format} aria-label={formatLabel(format)} aria-pressed={format === value}
        disabled={disabled} onClick={() => { if (format !== value) change(format) }}>
        <span aria-hidden style={{ width: width / 10, height: height / 10 }} />
        <Typography as="span" variant="memoryBodyMedium">{width / 10}×{height / 10} см</Typography>
      </button>
    })}
  </div>
}
