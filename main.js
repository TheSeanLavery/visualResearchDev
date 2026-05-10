import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import GUI from 'lil-gui';
import { generateTextures, renderTargetToCanvas, updateCanvasPreview } from './generator.js';
import './style.css';

const vertexShader = `
#include <common>
#include <shadowmap_pars_vertex>
attribute vec4 tangent;
varying vec2 vUv;
varying vec3 vViewDir;
varying vec3 vLightDir;
varying vec3 vNormalWorld;
varying vec3 vNormalLocal;
varying vec3 vWorldPos;

uniform vec3 uLightPosWorld;

void main() {
    // Pass raw UV to fragment shader, we will expand it there if needed
    vUv = uv;
    
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    
    // Create the Tangent-Bitangent-Normal (TBN) Matrix
    vec3 T = normalize(vec3(modelMatrix * vec4(tangent.xyz, 0.0)));
    vec3 N = normalize(vec3(modelMatrix * vec4(normal, 0.0)));
    vec3 B = normalize(cross(N, T)) * tangent.w;
    mat3 TBN = mat3(T, B, N);

    vec3 objectNormal = normal;
    vec3 transformedNormal = normalize(normalMatrix * objectNormal);
    #include <shadowmap_vertex>
    
    vec3 viewDirWorld = cameraPosition - worldPosition.xyz;
    vViewDir = viewDirWorld * TBN;

    vec3 lightDirWorld = uLightPosWorld - worldPosition.xyz;
    vLightDir = lightDirWorld * TBN;

    vNormalWorld = N;
    vNormalLocal = normal;
    vWorldPos = worldPosition.xyz;

    gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

const fragmentShader = `
#include <common>
#include <packing>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <shadowmask_pars_fragment>

uniform sampler2D uColorMap;
uniform sampler2D uHeightMap;
uniform float uPhysicalDepth;
uniform vec2 uUvScale;
uniform float uCurvatureRadius;
uniform bool uWrapUv;
uniform float uMinLayers;
uniform float uMaxLayers;
uniform float uShadowSoftness;
uniform float uNormalStrength;
uniform vec3 uLightPosWorld;
uniform mat4 projectionMatrix;

varying vec2 vUv;
varying vec3 vViewDir;
varying vec3 vLightDir;
varying vec3 vNormalWorld;
varying vec3 vNormalLocal;
varying vec3 vWorldPos;

// Interleaved Gradient Noise for Dithering
float ign(vec2 v) {
    vec3 magic = vec3(0.06711056, 0.00583715, 52.9829189);
    return fract(magic.z * fract(dot(v, magic.xy)));
}

// The Parallax Raymarching Function
vec2 parallaxOcclusionMapping(vec2 texCoords, vec3 viewDir, vec2 dynamicUvScale, out float finalLayerDepth) {
    float numLayers = mix(uMaxLayers, uMinLayers, abs(dot(vec3(0.0, 0.0, 1.0), viewDir)));
    
    float layerDepth = 1.0 / numLayers;
    float currentLayerDepth = 0.0;
    
    float viewZ = max(abs(viewDir.z), 0.001);
    
    // Pure Physical Parallax
    vec2 P = (viewDir.xy / viewZ) * (uPhysicalDepth / dynamicUvScale); 
    vec2 deltaTexCoords = P / numLayers;
    
    vec2 currentTexCoords = texCoords;
    bool hit = false;
    
    while(currentLayerDepth < 1.0) {
        currentTexCoords -= deltaTexCoords;
        currentLayerDepth += layerDepth;
        
        // Only sample if inside the texture bounds (unless geometry wraps)
        bool outOfBounds = currentTexCoords.x < 0.0 || currentTexCoords.x > 1.0 || 
                           currentTexCoords.y < 0.0 || currentTexCoords.y > 1.0;
                           
        if (!outOfBounds || uWrapUv) {
            float depthMapValue = 1.0 - texture2D(uHeightMap, fract(currentTexCoords)).r;
            if(currentLayerDepth >= depthMapValue) {
                hit = true;
                break;
            }
        }
    }
    
    if (hit) {
        // --- Relief Mapping (Binary Search) ---
        vec2 halfTexCoords = deltaTexCoords * 0.5;
        float halfDepth = layerDepth * 0.5;
        
        // Step back half a step to start the binary search
        currentTexCoords += halfTexCoords;
        currentLayerDepth -= halfDepth;
        
        for(int i = 0; i < 8; i++) {
            halfTexCoords *= 0.5;
            halfDepth *= 0.5;
            
            float depthMapValue = 1.0; // Assume deep empty air if outside bounds
            bool outOfBounds = currentTexCoords.x < 0.0 || currentTexCoords.x > 1.0 || 
                               currentTexCoords.y < 0.0 || currentTexCoords.y > 1.0;
                               
            if (!outOfBounds || uWrapUv) {
                depthMapValue = 1.0 - texture2D(uHeightMap, fract(currentTexCoords)).r;
            }
            
            if(currentLayerDepth < depthMapValue) {
                // Ray is above surface or in empty air, go deeper
                currentTexCoords -= halfTexCoords;
                currentLayerDepth += halfDepth;
            } else {
                // Ray is below surface, go up
                currentTexCoords += halfTexCoords;
                currentLayerDepth -= halfDepth;
            }
        }
    }
    
    finalLayerDepth = currentLayerDepth;
    return currentTexCoords;
}

void main() {
    vec3 viewDir = normalize(vViewDir);
    vec3 N = normalize(vNormalWorld);
    
    // --- Bulletproof Dynamic UV Scale ---
    vec2 st1 = dFdx(vUv);
    vec2 st2 = dFdy(vUv);
    float det = st1.s * st2.t - st2.s * st1.t;
    
    vec2 dynamicUvScale = uUvScale;
    if (abs(det) > 0.00001) {
        vec3 q1 = dFdx(vWorldPos);
        vec3 q2 = dFdy(vWorldPos);
        vec3 T_dyn = (q1 * st2.t - q2 * st1.t) / det;
        vec3 B_dyn = (-q1 * st2.s + q2 * st1.s) / det;
        dynamicUvScale = clamp(vec2(length(T_dyn), length(B_dyn)), vec2(0.1), vec2(100.0));
    }
    
    float depth;
    vec2 displacedUv = parallaxOcclusionMapping(vUv, viewDir, dynamicUvScale, depth);
    
    float alpha = 1.0;
    
    // --- True Ray-Exit Silhouette Clipping ---
    bool faceWraps = uWrapUv;
    float R = uCurvatureRadius;
    
    // Auto-detect the flat caps of the cylinder based on the local geometry normal
    if (R == 3.0 && abs(vNormalLocal.y) > 0.9) {
        faceWraps = false; // The flat cap does not wrap!
        R = 10000.0;       // The flat cap is an infinite flat plane!
    }
    
    if (!faceWraps) {
        // Flat Faces: Discard if the ray shot off the edge of the UV map
        if (displacedUv.x < 0.0 || displacedUv.x > 1.0 || displacedUv.y < 0.0 || displacedUv.y > 1.0) {
            discard;
        }
    } else {
        // Curved Faces: Discard if the ray physically exited the back of the object!
        if (R < 1000.0) {
            float h = uPhysicalDepth;
            float viewZ = max(viewDir.z, 0.001);
            
            // The exact physical length the ray traveled to hit the depth map
            float physicalDistanceToHit = (depth * h) / viewZ;
            
            // The exact physical length of a chord through the sphere/cylinder before it exits the other side
            float physicalDistanceToExit = 2.0 * R * viewZ;
            
            if (physicalDistanceToHit > physicalDistanceToExit) {
                // The ray hit a fake "Tangent Space" brick that is physically located outside the real object!
                discard;
            }
        }
    }

    // --- Dynamic Normal Mapping (Finite Differences) ---
    vec2 eps = vec2(0.005, 0.0);
    float h0 = 1.0 - texture2D(uHeightMap, fract(displacedUv)).r;
    float hx = 1.0 - texture2D(uHeightMap, fract(displacedUv + eps.xy)).r;
    float hy = 1.0 - texture2D(uHeightMap, fract(displacedUv + eps.yx)).r;
    float dx = ((hx - h0) * uPhysicalDepth) / (eps.x * dynamicUvScale.x);
    float dy = ((hy - h0) * uPhysicalDepth) / (eps.x * dynamicUvScale.y);
    vec3 normal = normalize(vec3(-dx * uNormalStrength, -dy * uNormalStrength, 1.0));
    
    // --- Procedural Ambient Occlusion ---
    float ao = mix(1.0, 0.4, depth);
    
    // --- AAA Self-Shadowing (Inigo Quilez Soft Shadows + IGN Dithering) ---
    vec3 L = normalize(vLightDir);
    float shadow = 1.0;
    if (L.z > 0.0) {
        vec2 P_shadow = (L.xy / L.z) * (uPhysicalDepth / dynamicUvScale);
        float shadowStepDepth = depth / 32.0;
        vec2 shadowDelta = P_shadow * shadowStepDepth;
        
        vec2 currentShadowUv = fract(displacedUv);
        float currentShadowDepth = depth;
        
        // Physical distance per step for accurate soft shadow math
        float physicalStepDist = length(vec3(shadowDelta * dynamicUvScale, shadowStepDepth * uPhysicalDepth));
        
        // IGN Dithering: Offset start position by sub-pixel noise
        float noise = ign(gl_FragCoord.xy);
        
        // Depth Bias to prevent self-shadow acne
        float bias = 0.02;
        currentShadowDepth -= bias;
        
        // Advance by noise fraction
        currentShadowUv += shadowDelta * noise;
        currentShadowDepth -= shadowStepDepth * noise;
        
        for(int i = 0; i < 32; i++) {
            currentShadowUv += shadowDelta;
            currentShadowDepth -= shadowStepDepth;
            
            if (currentShadowDepth <= 0.0 || currentShadowUv.x < 0.0 || currentShadowUv.x > 1.0 || currentShadowUv.y < 0.0 || currentShadowUv.y > 1.0) break;
            
            float heightMapDepth = 1.0 - texture2D(uHeightMap, fract(currentShadowUv)).r;
            
            // Physical distance from ray to surface (Positive = Ray is ABOVE surface, Negative = Ray is BLOCKED)
            float physicalDistToSurface = (heightMapDepth - currentShadowDepth) * uPhysicalDepth;
            
            if (physicalDistToSurface < 0.0) {
                // Ray is fully blocked by the stone
                shadow = 0.0;
                break;
            } else {
                // Ray is flying over the surface. Calculate soft penumbra based on physical proximity.
                float distTraveled = (float(i) + noise) * physicalStepDist + bias;
                shadow = min(shadow, uShadowSoftness * physicalDistToSurface / distTraveled);
            }
        }
        shadow = max(shadow, 0.15); // Ambient shadow floor
    } else {
        shadow = 0.15;
    }

    // Multiply our self-shadowing by the external Three.js shadow map mask
    float externalShadow = getShadowMask();
    shadow *= externalShadow;

    vec4 albedo = texture2D(uColorMap, displacedUv);
    
    // --- Final Lighting Assembly ---
    float lightDistance = length(vLightDir);
    float attenuation = 1.0 / (1.0 + 0.1 * lightDistance + 0.02 * (lightDistance * lightDistance));
    
    vec3 lightColor = vec3(1.0, 0.9, 0.7) * attenuation;
    
    // Terminator Artifact Fix (Horizon Occlusion)
    // Smoothly fade out the direct light as the macro-surface tilts away from the sun
    float macroFade = smoothstep(0.0, 0.15, L.z);
    float diffuse = max(dot(normal, L), 0.0) * macroFade;
    
    vec3 ambient = albedo.rgb * vec3(0.2, 0.25, 0.3) * ao;
    vec3 litColor = ambient + albedo.rgb * lightColor * diffuse * shadow;
    
    gl_FragColor = vec4(litColor, alpha);
    
    // --- True Pixel Depth Offset (Screen Space) ---
    // Calculate the true 3D World Position of the deep pixel
    vec3 V_world = normalize(cameraPosition - vWorldPos);
    // distance = (depth * uPhysicalDepth) / dot(V_world, N)
    float dotVN = max(dot(V_world, N), 0.05);
    float physicalDistance = (depth * uPhysicalDepth) / dotVN;
    
    // Push the fragment backwards in world space along the view ray
    vec3 trueWorldPos = vWorldPos - V_world * physicalDistance;
    vec4 clipPos = projectionMatrix * viewMatrix * vec4(trueWorldPos, 1.0);
    gl_FragDepth = (clipPos.z / clipPos.w) * 0.5 + 0.5;
}
`;

// Scene Setup
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1000);
camera.position.set(0, 5, 5);
camera.lookAt(0, 0, 0);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
document.body.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;

const pomShapes = {
    'Plane': { geo: new THREE.PlaneGeometry(10, 10), uvScale: new THREE.Vector2(10, 10), radius: 10000.0, wrapUv: false },
    'Cube': { geo: new THREE.BoxGeometry(5, 5, 5), uvScale: new THREE.Vector2(5, 5), radius: 10000.0, wrapUv: false },
    'Cylinder': { geo: new THREE.CylinderGeometry(3, 3, 6, 64), uvScale: new THREE.Vector2(2 * Math.PI * 3, 6), radius: 3.0, wrapUv: true },
    'Sphere': { geo: new THREE.SphereGeometry(4, 64, 64), uvScale: new THREE.Vector2(2 * Math.PI * 4, Math.PI * 4), radius: 4.0, wrapUv: true },
    'Torus Knot': { geo: new THREE.TorusKnotGeometry(3, 1, 128, 32), uvScale: new THREE.Vector2(2 * Math.PI * 3, 2 * Math.PI * 1), radius: 1.0, wrapUv: true }
};

// CRITICAL: We must compute tangents for ALL shapes so the TBN matrix works!
for (const key in pomShapes) {
    pomShapes[key].geo.computeTangents();
}

const { diffuse, height, diffuseTarget, heightTarget, size } = generateTextures(renderer, null, null, 0);

const diffuseCanvas = renderTargetToCanvas(renderer, diffuseTarget, size, size);
diffuseCanvas.id = 'diffuse-canvas';
diffuseCanvas.style.width = '128px';
diffuseCanvas.style.height = '128px';
document.getElementById('diffuse-preview').appendChild(diffuseCanvas);

const heightCanvas = renderTargetToCanvas(renderer, heightTarget, size, size);
heightCanvas.id = 'height-canvas';
heightCanvas.style.width = '128px';
heightCanvas.style.height = '128px';
document.getElementById('height-preview').appendChild(heightCanvas);

const uniforms = {
    ...THREE.UniformsLib['lights'],
    uColorMap: { value: diffuse },
    uHeightMap: { value: height },
    uPhysicalDepth: { value: 0.15 },
    uUvScale: { value: pomShapes['Plane'].uvScale },
    uCurvatureRadius: { value: pomShapes['Plane'].radius },
    uWrapUv: { value: pomShapes['Plane'].wrapUv },
    uMinLayers: { value: 16.0 },
    uMaxLayers: { value: 128.0 },
    uShadowSoftness: { value: 6.0 },
    uNormalStrength: { value: 4.0 },
    uLightPosWorld: { value: new THREE.Vector3(0, 5, 0) },
    projectionMatrix: { value: camera.projectionMatrix }
};

const material = new THREE.ShaderMaterial({
    uniforms: uniforms,
    vertexShader: vertexShader,
    fragmentShader: fragmentShader,
    side: THREE.FrontSide,
    transparent: true,
    lights: true,
    extensions: { derivatives: true }
});

const mesh = new THREE.Mesh(pomShapes['Plane'].geo, material);
// Rotate mesh so we can look at it from an angle initially
mesh.rotation.x = -Math.PI / 2;
mesh.receiveShadow = true;
mesh.castShadow = true;
scene.add(mesh);

// Add dynamic intersecting object
const objects = {
    'Torus Knot': new THREE.TorusKnotGeometry(2, 0.6, 128, 32),
    'Cube': new THREE.BoxGeometry(3, 3, 3),
    'Cylinder': new THREE.CylinderGeometry(1.5, 1.5, 4, 32),
    'Sphere': new THREE.SphereGeometry(2, 64, 64)
};

const bigMat = new THREE.MeshStandardMaterial({ color: 0xff4444, roughness: 0.2, metalness: 0.1 });
const bigObject = new THREE.Mesh(objects['Torus Knot'], bigMat);
bigObject.position.set(0, 1, 0); // Intersecting the floor slightly
bigObject.castShadow = true;
scene.add(bigObject);

// Add dynamic Orbiting PointLight
const pointLight = new THREE.PointLight(0xffaa55, 100, 50);
pointLight.castShadow = true;
pointLight.shadow.mapSize.width = 1024;
pointLight.shadow.mapSize.height = 1024;
scene.add(pointLight);

// Light visualizer sphere
const lightSphere = new THREE.Mesh(new THREE.SphereGeometry(0.2), new THREE.MeshBasicMaterial({color: 0xffffff}));
pointLight.add(lightSphere);

const ambientLight = new THREE.AmbientLight(0x404040, 2);
scene.add(ambientLight);

const gui = new GUI({ title: 'Parallax Engine' });

const envConfig = {
    texture: 'Cobblestone',
    object: 'Torus Knot',
    pomShape: 'Plane'
};

const envFolder = gui.addFolder('Environment');

envFolder.add(envConfig, 'pomShape', Object.keys(pomShapes)).name('POM Shape').onChange(v => {
    mesh.geometry = pomShapes[v].geo;
    uniforms.uUvScale.value = pomShapes[v].uvScale;
    uniforms.uCurvatureRadius.value = pomShapes[v].radius;
    uniforms.uWrapUv.value = pomShapes[v].wrapUv;
    
    if (v === 'Plane') {
        mesh.rotation.x = -Math.PI / 2;
        mesh.rotation.y = 0;
    } else {
        mesh.rotation.x = 0;
        mesh.rotation.y = 0;
    }
});

envFolder.add(envConfig, 'object', Object.keys(objects)).name('Intersect Object').onChange(v => {
    bigObject.geometry = objects[v];
});
envFolder.add(envConfig, 'texture', ['Cobblestone', 'Brick']).name('Texture').onChange(v => {
    const mode = v === 'Brick' ? 1 : 0;
    generateTextures(renderer, diffuseTarget, heightTarget, mode);
    updateCanvasPreview(renderer, diffuseTarget, document.getElementById('diffuse-canvas'), size);
    updateCanvasPreview(renderer, heightTarget, document.getElementById('height-canvas'), size);
});

const pomFolder = gui.addFolder('POM Settings');
pomFolder.add(uniforms.uPhysicalDepth, 'value', 0.0, 1.0).name('Physical Depth');
pomFolder.add(uniforms.uMinLayers, 'value', 1, 128).name('Min Layers').step(1);
pomFolder.add(uniforms.uMaxLayers, 'value', 1, 256).name('Max Layers').step(1);
pomFolder.add(uniforms.uShadowSoftness, 'value', 1.0, 32.0).name('Shadow Softness');
pomFolder.add(uniforms.uNormalStrength, 'value', 1.0, 10.0).name('Normal Strength');

function animate() {
    requestAnimationFrame(animate);
    controls.update();
    const time = Date.now() * 0.001;
    
    // Orbit the light
    pointLight.position.x = Math.sin(time * 0.5) * 5;
    pointLight.position.y = 3;
    pointLight.position.z = Math.cos(time * 0.5) * 5;
    uniforms.uLightPosWorld.value.copy(pointLight.position);
    
    // Rotate the massive object
    bigObject.rotation.x += 0.005;
    bigObject.rotation.y += 0.01;
    
    renderer.render(scene, camera);
}

animate();

window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});
