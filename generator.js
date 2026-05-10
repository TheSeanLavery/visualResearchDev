import * as THREE from 'three';

const voronoiFragment = `
varying vec2 vUv;
uniform bool uIsHeightMap;
uniform float uScale;
uniform int uTextureMode;

// Pseudo-random 2D vector
vec2 random2(vec2 p) {
    return fract(sin(vec2(dot(p,vec2(127.1,311.7)),dot(p,vec2(269.5,183.3))))*43758.5453);
}

void main() {
    float height = 1.0;
    vec3 mortarColor = vec3(0.05, 0.05, 0.05);
    vec3 stoneColorBase = vec3(0.4, 0.35, 0.3);
    float noise = fract(sin(dot(vUv, vec2(12.9898, 78.233))) * 43758.5453);
    
    if (uTextureMode == 0) {
        // --- COBBLESTONE (Voronoi) ---
        vec2 st = vUv * uScale; 
        vec2 i_st = floor(st);
        vec2 f_st = fract(st);

        float m_dist = 1.0; 
        for (int y= -1; y <= 1; y++) {
            for (int x= -1; x <= 1; x++) {
                vec2 neighbor = vec2(float(x),float(y));
                vec2 gridPoint = i_st + neighbor;
                gridPoint = mod(gridPoint, uScale); 
                vec2 point = random2(gridPoint);
                vec2 diff = neighbor + point - f_st;
                m_dist = min(m_dist, length(diff));
            }
        }
        height = 1.0 - m_dist * 1.5;
        height = smoothstep(0.0, 1.0, height);
        height = pow(height, 0.4); // Flat tops
    } else {
        // --- BRICK (Staggered Grid) ---
        vec2 st = vUv * uScale * vec2(1.0, 2.0); // Bricks are twice as wide as tall
        
        // Stagger every other row
        if(fract(st.y * 0.5) > 0.5) {
            st.x += 0.5;
        }
        
        vec2 f_st = fract(st);
        
        // Distance to the nearest edge (0.0 at edge, 0.5 at center)
        float dist_x = min(f_st.x, 1.0 - f_st.x) * 2.0; 
        float dist_y = min(f_st.y, 1.0 - f_st.y) * 4.0; // Deeper horizontal mortar
        
        float dist = min(dist_x, dist_y);
        
        // Mortar gap width and bevel
        height = smoothstep(0.05, 0.2, dist); 
        height = pow(height, 0.1); // Extremely flat brick face with sharp bevel
        
        stoneColorBase = vec3(0.55, 0.25, 0.2); // Reddish-brown brick color
    }

    if (uIsHeightMap) {
        gl_FragColor = vec4(vec3(height), 1.0);
    } else {
        vec3 stoneColor = stoneColorBase + noise * 0.1;
        vec3 finalColor = mix(mortarColor, stoneColor, smoothstep(0.1, 0.3, height));
        gl_FragColor = vec4(finalColor, 1.0);
    }
}
`;

export function generateTextures(renderer, existingDiffuse, existingHeight, textureMode = 0) {
    const size = 1024;
    const diffuseTarget = existingDiffuse || new THREE.WebGLRenderTarget(size, size);
    const heightTarget = existingHeight || new THREE.WebGLRenderTarget(size, size);
    
    // Ensure the generated textures repeat properly in the main shader
    diffuseTarget.texture.wrapS = THREE.RepeatWrapping;
    diffuseTarget.texture.wrapT = THREE.RepeatWrapping;
    heightTarget.texture.wrapS = THREE.RepeatWrapping;
    heightTarget.texture.wrapT = THREE.RepeatWrapping;
    
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const scene = new THREE.Scene();
    
    const vertexShader = `
        varying vec2 vUv;
        void main() {
            vUv = uv;
            gl_Position = vec4(position, 1.0);
        }
    `;
    
    const material = new THREE.ShaderMaterial({
        vertexShader,
        fragmentShader: voronoiFragment,
        uniforms: {
            uIsHeightMap: { value: false },
            uScale: { value: 8.0 },
            uTextureMode: { value: textureMode }
        }
    });
    
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    scene.add(plane);
    
    // 1. Render Diffuse (Albedo) Pass
    material.uniforms.uIsHeightMap.value = false;
    renderer.setRenderTarget(diffuseTarget);
    renderer.render(scene, camera);
    
    // 2. Render Height Pass
    material.uniforms.uIsHeightMap.value = true;
    renderer.setRenderTarget(heightTarget);
    renderer.render(scene, camera);
    
    // Cleanup state
    renderer.setRenderTarget(null);
    
    return { 
        diffuse: diffuseTarget.texture, 
        height: heightTarget.texture, 
        diffuseTarget, 
        heightTarget, 
        size 
    };
}

export function renderTargetToCanvas(renderer, renderTarget, width, height) {
    const buffer = new Uint8Array(width * height * 4);
    renderer.readRenderTargetPixels(renderTarget, 0, 0, width, height, buffer);
    
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    
    const imgData = new ImageData(new Uint8ClampedArray(buffer), width, height);
    
    // Render targets are read upside down, so flip it
    const flipped = new ImageData(width, height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const srcIdx = (y * width + x) * 4;
            const destIdx = ((height - 1 - y) * width + x) * 4;
            flipped.data[destIdx] = imgData.data[srcIdx];
            flipped.data[destIdx+1] = imgData.data[srcIdx+1];
            flipped.data[destIdx+2] = imgData.data[srcIdx+2];
            flipped.data[destIdx+3] = imgData.data[srcIdx+3];
        }
    }
    
    ctx.putImageData(flipped, 0, 0);
    return canvas;
}

export function updateCanvasPreview(renderer, renderTarget, canvas, size) {
    if (!canvas) return;
    const buffer = new Uint8Array(size * size * 4);
    renderer.readRenderTargetPixels(renderTarget, 0, 0, size, size, buffer);
    const ctx = canvas.getContext('2d');
    const imgData = new ImageData(new Uint8ClampedArray(buffer), size, size);
    
    const flipped = new ImageData(size, size);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const srcIdx = (y * size + x) * 4;
            const destIdx = ((size - 1 - y) * size + x) * 4;
            flipped.data[destIdx] = imgData.data[srcIdx];
            flipped.data[destIdx+1] = imgData.data[srcIdx+1];
            flipped.data[destIdx+2] = imgData.data[srcIdx+2];
            flipped.data[destIdx+3] = imgData.data[srcIdx+3];
        }
    }
    ctx.putImageData(flipped, 0, 0);
}
