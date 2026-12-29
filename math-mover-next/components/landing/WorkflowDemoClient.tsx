'use client';

import dynamic from 'next/dynamic';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { workflowScrollSpan } from './workflow-demo-timeline';
import './workflow-demo.css';

// Keep the measured composer and GeoGebra in a separate client bundle.
// The fallback reserves the same scroll space, so cases stay at a stable offset.
const WorkflowDemo=dynamic(()=>import('./WorkflowDemo'),{ssr:false,loading:()=>
  <section className="workflow-story" aria-label="数学工作流演示">
    <div className="workflow-sticky workflow-loading" role="status">
      <img src="/workflow-preview/problem.png" width="2048" height="645" alt="椭圆与动点的数学题图"/>
      <p>从一张题图，构建可探索的图形。</p>
      <a href="#connection">查看模型接入</a>
    </div>
  </section>
});

export default function WorkflowDemoClient({embedded=false}:{embedded?:boolean}){
  const hostRef = useRef<HTMLDivElement>(null);
  const [shouldLoad, setShouldLoad] = useState(false);
  useEffect(() => {
    const host = hostRef.current;
    if (!host || shouldLoad) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      setShouldLoad(true);
      observer.disconnect();
    }, { rootMargin: '200px 0px' });
    observer.observe(host);
    return () => observer.disconnect();
  }, [shouldLoad]);
  return <div ref={hostRef} className={`workflow-host${embedded?' workflow-embedded':''}`} style={{'--workflow-scroll-span':`${workflowScrollSpan}vh`} as CSSProperties}>
    {shouldLoad ? <WorkflowDemo embedded={embedded}/> : <section className="workflow-story" aria-label="数学工作流演示">
      <div className="workflow-sticky workflow-loading" role="status">
        <picture><source srcSet="/workflow-preview/problem.webp" type="image/webp"/><img src="/workflow-preview/problem.png" width="2048" height="645" alt="椭圆与动点的数学题图"/></picture>
        <p>从一张题图，构建可探索的图形。</p>
        <a href="#connection">查看模型接入</a>
      </div>
    </section>}
  </div>;
}
