import puppeteer from 'puppeteer'
import fs from 'fs'
import path from 'path'

const browser = await puppeteer.launch({ headless: false, devtools: true })
const page = await browser.newPage()

await page.goto('https://assetstore.unity.com/packages/2d/gui/ui-kit-pro-kawaii-181576#content')
await page.setViewport({ width: 1080, height: 1024 })

interface Nodo {
  path: string
  folders: Nodo[]
  files: string[]
}
interface Image {
  name: string
  url: string | null
  path: string
}

function transformName(string: string): string {
  return string
    .trim()
    .replace(/^UI/, 'ui')
    .replace(/([a-z])UI/g, '$1_ui')
    .replace(/^([A-Z])/, match => match.toLowerCase())
    .replace(/([A-Z]+)(?=[A-Z][a-z])/g, match => `_${match.toLowerCase()}`)
    .replace(/([A-Z])/g, match => `_${match.toLowerCase()}`)
    .replace(/ /g, '_')
    .replace(/_+/g, '_')
}

async function procesarTodo(): Promise<{ structure: Nodo; images: Image[] }> {
  await page.waitForSelector('._3FTFP', { visible: true })

  const result = await page.evaluate(transformNameFn => {
    const transformName = new Function('return ' + transformNameFn)()

    function procesarNodo(folder: HTMLButtonElement, ruta: string = ''): { structure: Nodo; images: Image[] } {
      const container = folder.parentElement!.nextElementSibling

      if (!container) {
        console.log('No hay container para:', folder)
        return { structure: { path: ruta, folders: [], files: [] }, images: [] }
      }

      const folderOpen = container.childNodes.length > 0
      if (!folderOpen) {
        folder.click()
      }

      const folders = [...container.querySelectorAll(':scope ._3FTFP')] as HTMLButtonElement[]
      const files = [...container.querySelectorAll(':scope ._2_W2p._1PwS0')] as HTMLButtonElement[]

      const nombreActual = folder.textContent?.trim() || 'root'
      const rutaActual = ruta ? `${ruta}/${nombreActual}` : nombreActual

      if (files.length > 0) {
        console.log(`Archivos en ${rutaActual}:`, files.length)
      }

      // Asignar ID a cada archivo usando path/nombre
      files.forEach(f => {
        const originalName = f.textContent?.trim() || ''
        const transformedName = transformName(originalName)
        // ID es ahora path/nombre
        f.id = `${rutaActual}/${transformedName}`
      })

      const node = folders.map(f => procesarNodo(f, rutaActual))

      return {
        structure: {
          path: rutaActual,
          folders: node.map(n => n.structure),
          files: files.map(f => f.textContent?.trim() || '')
        },
        images: [
          ...files
            .filter(i => i.innerText.endsWith('.png'))
            .map(f => ({
              name: transformName(f.textContent || ''),
              url: null,
              path: rutaActual
            })),
          ...node.flatMap(n => n.images)
        ]
      }
    }

    const inicio = document.querySelector('._3FTFP') as HTMLButtonElement
    if (inicio) {
      return procesarNodo(inicio)
    }

    return { structure: { path: '', folders: [], files: [] }, images: [] }
  }, transformName.toString())

  // Filtrar imágenes ya descargadas
  const totalOriginal = result.images.length
  result.images = result.images.filter(img => {
    const filePath = path.join(img.path, img.name)
    const exists = fs.existsSync(filePath)

    if (exists) {
      console.log(`⏭️  Saltando (ya existe): ${filePath}`)
    }

    return !exists
  })

  const imagenesRestantes = result.images.length
  const imagenesOmitidas = totalOriginal - imagenesRestantes

  console.log(`\n📊 Resumen:`)
  console.log(`   Total de imágenes: ${totalOriginal}`)
  console.log(`   Ya descargadas: ${imagenesOmitidas}`)
  console.log(`   Por descargar: ${imagenesRestantes}\n`)

  if (imagenesRestantes === 0) {
    console.log('✅ Todas las imágenes ya están descargadas!')
    return result
  }

  console.log(`Procesando ${imagenesRestantes} imágenes...`)

  const urlsUsadas = new Set<string>()

  for (let i = 0; i < result.images.length; i++) {
    const image = result.images[i]
    console.log(`[${i + 1}/${imagenesRestantes}] Procesando: ${image.path}/${image.name}`)

    try {
      // Click usando el ID que es path/nombre
      const fullId = `${image.path}/${image.name}`
      await page.evaluate(id => {
        const elemento = document.getElementById(id)
        if (elemento) {
          elemento.click()
        } else {
          console.error(`No se encontró elemento con ID: ${id}`)
        }
      }, fullId)

      try {
        await page.waitForFunction(
          () => {
            const imageContainer = document.querySelector('._3B2GS')
            return imageContainer?.querySelector('._4xZIp.Zo1do') !== null
          },
          { timeout: 2000 }
        )
      } catch {
        console.log('  ⚡ Loader no apareció (carga rápida)')
      }

      try {
        await page.waitForFunction(
          () => {
            const imageContainer = document.querySelector('._3B2GS')
            return imageContainer?.querySelector('._4xZIp.Zo1do') === null
          },
          { timeout: 10000 }
        )
      } catch {
        console.log('  ⚠️ Timeout esperando que desaparezca el loader, continuando...')
      }

      const url = await page.evaluate(() => {
        const imageContainer = document.querySelector('._3B2GS')
        return imageContainer?.querySelector('img')?.src || null
      })

      // if (url && urlsUsadas.has(url)) {
      //   const imagenDuplicada = result.images.find(img => img.url === url)
      //   throw new Error(
      //     `¡URL DUPLICADA DETECTADA!\n` +
      //       `  Imagen actual: ${image.path}/${image.name}\n` +
      //       `  URL duplicada: ${url}\n` +
      //       `  Ya usada por: ${imagenDuplicada?.path}/${imagenDuplicada?.name || 'desconocida'}`
      //   )
      // }

      result.images[i].url = url

      if (url) {
        urlsUsadas.add(url)
      }

      console.log(`  ✓ URL obtenida: ${url?.substring(0, 50)}...`)

      // Descargar inmediatamente después de obtener la URL
      if (url) {
        await descargarImagen(image.path, image.name, url)
      }
    } catch (error) {
      console.error(`  ✗ Error procesando ${image.path}/${image.name}:`, error)
      throw error
    }
  }

  return result
}

async function descargarImagen(folderPath: string, nombre: string, url: string) {
  // Crear el directorio completo respetando la estructura (sin ./icons)
  const outputDir = folderPath

  // Crear todos los directorios necesarios recursivamente
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true })
  }

  try {
    const response = await fetch(url)

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`)
    }

    const buffer = await response.arrayBuffer()
    const filePath = path.join(outputDir, nombre)
    fs.writeFileSync(filePath, Buffer.from(buffer))

    console.log(`  💾 Guardada: ${filePath}`)
  } catch (error) {
    console.error(`  ✗ Error descargando ${nombre}:`, error)
  }
}

await procesarTodo()

await browser.close()
