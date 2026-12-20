import type { GetStaticProps, GetStaticPaths } from 'next'
import { scenes } from '../src/3d/routes'

export { default } from './index'

export const getStaticPaths: GetStaticPaths = async () => ({
  paths: Object.keys(scenes).map(level => ({ params: { level } })),
  fallback: false,
})

export const getStaticProps: GetStaticProps<{ initialScene: string }, { level: string }> = async ({ params }) => ({
  props: { initialScene: params!.level },
})
