---
layout: home
description: Small libraries for the parts of a backend that are easy to get wrong.
hero:
  name: Leyman
  tagline: Small libraries for the parts of a backend that are easy to get wrong.
  actions:
    - theme: brand
      text: Packages
      link: /packages/
    - theme: alt
      text: Demos
      link: /demos/
    - theme: alt
      text: Infrastructure
      link: /infrastructure/
    - theme: alt
      text: Framework
      link: /framework/
---

Some parts of a backend look simple and go wrong in production: retrying a `POST`, sharing a cached value between servers, checking who may see each row. Most of the packages here handle one problem like that, and each is published to npm on its own. Most are TypeScript for Node.js, and a few have a Go version too. The repository also holds the tooling that builds and checks them, demos tested against real services, and the infrastructure CI runs on.

## Packages

Six of them, and what each is for:

<FeaturedCards />

There are more in each category. Most have a getting-started page, guides and a reference here, and the smaller ones are documented by their README. [All packages →](/packages/)

<CategoryCards />

## Demos

Worked examples of open-source projects and services used together. Each one is a small package that isn't published, fully tested against real services, with a page on what it does and why. [All demos →](/demos/)

<DemoCards />

## Infrastructure

The real, deployed systems this repository runs on, and how they are built. [All infrastructure →](/infrastructure/)

<InfrastructureCards />

## Framework

The setup these packages are built on, written up as a framework that another repository can adopt a piece at a time. [Start here →](/framework/)

## For AI agents

[`llms.txt`](/llms.txt) lists every package, demo and piece of infrastructure, with links to its pages, npm and source. A package's README and types also ship with it on npm.
