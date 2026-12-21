import type { GetStaticProps, GetStaticPaths } from 'next'
import { defaultScene, scenes } from '../src/3d/routes'

export { default } from './index'

export const getStaticPaths: GetStaticPaths = async () => ({
  // Redirect early shared links to the new path when the lab initializes.
  paths: [...Object.keys(scenes), 'nature'].map(level => ({ params: { level } })),
  fallback: false,
})

export const getStaticProps: GetStaticProps<{ initialScene: string }, { level: string }> = async ({ params }) => ({
  props: { initialScene: params!.level === 'nature' ? defaultScene : params!.level },
})
