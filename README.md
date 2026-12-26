# 3D Headache Map

Mark where a headache hurts by painting directly onto a 3D head, instead of picking regions from a flat diagram.

![3D Headache Map](https://martinaperez.com/building/headache-map-stage-poster.jpg)

**Try the lab:** [headmap.martinaperez.com](https://headmap.martinaperez.com) · **In the product:** [vagalume.health](https://vagalume.health)

## Why it exists

Pain trackers usually ask you to choose a zone on a 2D outline. Headaches don't follow those borders: they wrap around the temples, sit behind the eyes, or spread down the neck. This project tested whether a 3D head lets people describe pain more naturally, and how to show intensity and spread without turning everything red.

It started as a spike and became the head map in [Vagalume](https://martinaperez.com/vagalume), a headache tracker. The thinking behind it is in [How do you represent something invisible?](https://martinaperez.com/notes/representing-pain)

## What's inside

- A head model you can rotate and paint on, with the painted areas mapped to anatomical regions
- A lab for comparing different visual languages for pain: intensity, spread and how it changes

## Stack

React, TanStack Start, Three.js with React Three Fiber and drei, Tailwind CSS, PostHog.

## Run it locally

```sh
bun install
bun run dev
```

## About

Designed and built by [Martina Pérez](https://martinaperez.com), Staff Product Designer at n8n. Part of [Building](https://martinaperez.com/building), a set of small projects that each test one question.
